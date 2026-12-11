import { execFile } from "node:child_process";
import type { Usage } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext, SessionEntry, Theme, ThemeColor } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

type CachedCost = {
	sessionId: string;
	leafId: string | null;
	cost: number;
};

const formatTokens = (count: number) => {
	if (count < 1000) return count.toString();
	if (count < 10_000) return `${(count / 1000).toFixed(1)}k`;
	if (count < 1_000_000) return `${Math.round(count / 1000)}k`;
	if (count < 10_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
	return `${Math.round(count / 1_000_000)}M`;
};

const sanitizeStatusText = (text: string) =>
	text
		.replace(/[\r\n\t]/g, " ")
		.replace(/ +/g, " ")
		.trim();

const getEntryUsage = (entry: SessionEntry): Usage | undefined => {
	if (entry.type === "usage") return entry.usage;
	if (entry.type === "message" && entry.message.role === "assistant") return entry.message.usage;
	if (entry.type === "message" && entry.message.role === "toolResult") return entry.message.usage;
	if (entry.type === "branch_summary" || entry.type === "compaction") return entry.usage;
	return undefined;
};

const computeCost = (entries: SessionEntry[]) => {
	let cost = 0;
	entries.forEach((entry) => {
		const usage = getEntryUsage(entry);
		if (usage) cost += usage.cost.total;
	});
	return cost;
};

const PARTIAL_BLOCKS = ["", "▏", "▎", "▍", "▌", "▋", "▊", "▉"];
const BAR_WIDTH = 8;

const buildProgressBar = (percent: number, fillColor: "accent" | "warning" | "error", theme: Theme) => {
	const clamped = Math.max(0, Math.min(100, percent));
	const exactCells = (clamped / 100) * BAR_WIDTH;
	const fullCells = Math.floor(exactCells);
	const remainderEighths = Math.round((exactCells - fullCells) * 8);
	const hasPartial = remainderEighths > 0 && remainderEighths < 8 && fullCells < BAR_WIDTH;
	const adjustedFull = remainderEighths === 8 ? Math.min(BAR_WIDTH, fullCells + 1) : fullCells;
	const partialChar = hasPartial ? PARTIAL_BLOCKS[remainderEighths] : "";
	const emptyCells = Math.max(0, BAR_WIDTH - adjustedFull - (hasPartial ? 1 : 0));

	const filled = "█".repeat(adjustedFull) + partialChar;
	const empty = "░".repeat(emptyCells);
	return `${filled ? theme.fg(fillColor, filled) : ""}${empty ? theme.fg("dim", empty) : ""}`;
};

const buildContextPart = (ctx: ExtensionContext, theme: Theme) => {
	const contextUsage = ctx.getContextUsage();
	const contextWindow = contextUsage?.contextWindow ?? ctx.model?.contextWindow ?? 0;
	const hasUsage = contextUsage?.tokens != null && contextUsage?.percent != null;
	const percentValue = contextUsage?.percent ?? 0;

	const barColor = percentValue > 90 ? "error" : percentValue > 70 ? "warning" : "accent";
	const countColor = percentValue > 90 ? "error" : percentValue > 70 ? "warning" : "text";
	const pctColor = percentValue > 90 ? "error" : percentValue > 70 ? "warning" : "muted";
	const bar = buildProgressBar(hasUsage ? percentValue : 0, barColor, theme);

	const usedText = hasUsage ? formatTokens(contextUsage.tokens) : "?";
	const countPart = theme.fg(countColor, `${usedText}/${formatTokens(contextWindow)}`);
	const pctPart = hasUsage ? ` ${theme.fg(pctColor, `(${percentValue.toFixed(1)}%)`)}` : "";

	return `${bar} ${countPart}${pctPart}`;
};

const buildCostPart = (cost: number, theme: Theme) => {
	const color = cost >= 5 ? "error" : cost >= 1 ? "warning" : "success";
	return theme.bold(theme.fg(color, `$${cost.toFixed(2)}`));
};

const THINKING_COLORS: Record<string, ThemeColor> = {
	off: "thinkingOff",
	minimal: "thinkingMinimal",
	low: "thinkingLow",
	medium: "thinkingMedium",
	high: "thinkingHigh",
	xhigh: "thinkingXhigh",
	max: "thinkingMax",
};

const buildRightSide = (ctx: ExtensionContext, pi: ExtensionAPI, theme: Theme) => {
	const model = ctx.model;
	const modelName = model?.id ?? "no-model";
	const styledModel = theme.fg("text", modelName);

	if (!model?.reasoning) return styledModel;

	const thinkingLevel = pi.getThinkingLevel() || "off";
	const thinkingColor = THINKING_COLORS[thinkingLevel] ?? "muted";
	const thinkingLabel = thinkingLevel === "off" ? "thinking off" : thinkingLevel;

	return `${styledModel}${theme.fg("dim", " • ")}${theme.fg(thinkingColor, thinkingLabel)}`;
};

export default (pi: ExtensionAPI) => {
	let enabled = true;
	let cached: CachedCost | undefined;
	let isDirty = false;
	let dirtyCheckInFlight = false;
	let dirtyCheckPending = false;
	let activeCwd: string | undefined;
	let requestRender: (() => void) | undefined;

	const invalidateCache = () => {
		cached = undefined;
	};

	const refreshDirty = (cwd?: string) => {
		const targetCwd = cwd ?? activeCwd;
		if (!targetCwd) return;
		activeCwd = targetCwd;

		if (dirtyCheckInFlight) {
			dirtyCheckPending = true;
			return;
		}

		dirtyCheckInFlight = true;
		execFile("git", ["status", "--porcelain"], { cwd: targetCwd, timeout: 1500 }, (err, stdout) => {
			dirtyCheckInFlight = false;
			const nextDirty = !err && stdout.trim().length > 0;
			if (nextDirty !== isDirty) {
				isDirty = nextDirty;
				requestRender?.();
			}
			if (dirtyCheckPending) {
				dirtyCheckPending = false;
				refreshDirty();
			}
		});
	};

	const getCost = (ctx: ExtensionContext) => {
		const sessionId = ctx.sessionManager.getSessionId();
		const leafId = ctx.sessionManager.getLeafId();
		if (cached && cached.sessionId === sessionId && cached.leafId === leafId) {
			return cached.cost;
		}
		const cost = computeCost(ctx.sessionManager.getEntries());
		cached = { sessionId, leafId, cost };
		return cost;
	};

	const installFooter = (ctx: ExtensionContext) => {
		if (!ctx.hasUI) return;
		activeCwd = ctx.sessionManager.getCwd();
		refreshDirty(activeCwd);

		ctx.ui.setFooter((tui, theme, footerData) => {
			requestRender = () => tui.requestRender();
			const unsub = footerData.onBranchChange(() => {
				refreshDirty();
				tui.requestRender();
			});

			return {
				dispose() {
					unsub();
					requestRender = undefined;
				},
				invalidate() {
					invalidateCache();
				},
				render(width: number) {
					const cost = getCost(ctx);
					const branch = footerData.getGitBranch();

					const sepDot = theme.fg("dim", " • ");
					const leftParts: string[] = [];
					if (branch) {
						const dirtyMark = isDirty ? theme.fg("warning", "*") : "";
						leftParts.push(`${theme.fg("bashMode", branch)}${dirtyMark}`);
					}
					leftParts.push(buildContextPart(ctx, theme));
					if (cost > 0) {
						leftParts.push(buildCostPart(cost, theme));
					}

					let statsLeft = leftParts.join(sepDot);
					let statsLeftWidth = visibleWidth(statsLeft);
					if (statsLeftWidth > width) {
						statsLeft = truncateToWidth(statsLeft, width, "...");
						statsLeftWidth = visibleWidth(statsLeft);
					}

					const rightSide = buildRightSide(ctx, pi, theme);
					const rightWidth = visibleWidth(rightSide);
					let statsLine = statsLeft;

					if (statsLeftWidth + 2 + rightWidth <= width) {
						const pad = " ".repeat(width - statsLeftWidth - rightWidth);
						statsLine = statsLeft + pad + rightSide;
					} else {
						const availableForRight = width - statsLeftWidth - 2;
						if (availableForRight > 0) {
							const truncatedRight = truncateToWidth(rightSide, availableForRight, "");
							const pad = " ".repeat(Math.max(0, width - statsLeftWidth - visibleWidth(truncatedRight)));
							statsLine = statsLeft + pad + truncatedRight;
						}
					}

					const lines = [statsLine];

					const extensionStatuses = footerData.getExtensionStatuses();
					if (extensionStatuses.size > 0) {
						const statusLine = Array.from(extensionStatuses.entries())
							.sort(([a], [b]) => a.localeCompare(b))
							.map(([, text]) => sanitizeStatusText(text))
							.join(" ");
						lines.push(truncateToWidth(statusLine, width, theme.fg("dim", "...")));
					}

					return lines;
				},
			};
		});
	};

	pi.on("session_start", (_event, ctx) => {
		invalidateCache();
		if (enabled) installFooter(ctx);
	});

	pi.on("message_end", () => invalidateCache());
	pi.on("turn_end", () => {
		invalidateCache();
		refreshDirty();
	});
	pi.on("tool_result", () => {
		invalidateCache();
		refreshDirty();
	});
	pi.on("session_compact", () => invalidateCache());
	pi.on("session_tree", () => invalidateCache());

	pi.registerCommand("token-footer", {
		description: "Toggle custom status footer",
		handler: async (_args, ctx) => {
			enabled = !enabled;
			if (enabled) {
				installFooter(ctx);
				ctx.ui.notify("Token footer enabled", "info");
			} else {
				ctx.ui.setFooter(undefined);
				ctx.ui.notify("Default footer restored", "info");
			}
		},
	});
};
