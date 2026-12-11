import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import { StringEnum } from "@earendil-works/pi-ai";
import {
	Editor,
	type EditorTheme,
	Key,
	matchesKey,
	Text,
	truncateToWidth,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { type Static, Type } from "typebox";

type FindingCategory = "scope-check" | "fix-before-review" | "your-call";
type DecisionAction = "implement" | "ignore" | "discuss";

interface Finding {
	id: string;
	category: FindingCategory;
	location: string;
	title: string;
	skills?: string[];
	detail?: string;
	suggestion?: string;
}

interface Decision {
	findingId: string;
	action: DecisionAction;
	note?: string;
}

interface TriageResult {
	scope?: string;
	findings: Finding[];
	decisions: Decision[];
	cancelled: boolean;
}

interface ActionOption {
	action: DecisionAction;
	key: string;
	label: string;
	description: string;
}

const ACTION_OPTIONS: ActionOption[] = [
	{ action: "implement", key: "i", label: "Implement", description: "Apply this change" },
	{ action: "ignore", key: "x", label: "Ignore", description: "Skip this finding" },
	{ action: "discuss", key: "t", label: "Talk about it", description: "Discuss before deciding" },
];

const CATEGORY_LABELS: Record<FindingCategory, string> = {
	"scope-check": "SCOPE CHECK",
	"fix-before-review": "FIX BEFORE REVIEW",
	"your-call": "YOUR CALL",
};

const FindingSchema = Type.Object({
	category: StringEnum(["scope-check", "fix-before-review", "your-call"] as const, {
		description: "Section from the merged ready-for-review report",
	}),
	location: Type.String({
		description: "File and line (e.g. 'src/hooks/use-drop-rules.ts:42') or 'PR scope' for one-thing",
	}),
	title: Type.String({
		description: "Concise one-line summary of the finding",
	}),
	skills: Type.Optional(
		Type.Array(Type.String(), {
			description: "Corroborating review skills (e.g. ['sandi-metz', 'comment-audit'])",
		}),
	),
	detail: Type.Optional(
		Type.String({
			description: "Optional extra context or trade-off explanation",
		}),
	),
	suggestion: Type.Optional(
		Type.String({
			description: "Optional concrete recommendation or refactor (the arrow line)",
		}),
	),
});

const TriageParamsSchema = Type.Object({
	scope: Type.Optional(
		Type.String({
			description: "One-line resolved scope summary (e.g. 'PR #1969 · base main · 6 files')",
		}),
	),
	findings: Type.Array(FindingSchema, {
		description: "Merged findings ordered by priority for the user to triage one at a time",
	}),
});

type TriageParams = Static<typeof TriageParamsSchema>;

const getOptionIndexForAction = (action: DecisionAction | undefined) => {
	if (!action) return 0;
	const index = ACTION_OPTIONS.findIndex((opt) => opt.action === action);
	return index >= 0 ? index : 0;
};

const getNextUndecidedIndex = (findings: Finding[], decisions: Record<string, Decision>, afterIndex: number) => {
	for (let i = afterIndex + 1; i < findings.length; i++) {
		if (!decisions[findings[i].id]) return i;
	}
	for (let i = 0; i <= afterIndex; i++) {
		if (!decisions[findings[i].id]) return i;
	}
	return -1;
};

const getDecisionSymbol = (action: DecisionAction | undefined, isCurrent: boolean, theme: Theme) => {
	if (isCurrent) return theme.fg("accent", "●");
	if (action === "implement") return theme.fg("success", "✓");
	if (action === "ignore") return theme.fg("dim", "×");
	if (action === "discuss") return theme.fg("warning", "?");
	return theme.fg("muted", "○");
};

const getDecisionBadge = (action: DecisionAction, theme: Theme) => {
	if (action === "implement") return theme.fg("success", "✓ Implement");
	if (action === "ignore") return theme.fg("dim", "× Ignore");
	return theme.fg("warning", "? Talk about it");
};

const getCategoryColor = (category: FindingCategory) => {
	if (category === "scope-check") return "warning" as const;
	if (category === "fix-before-review") return "accent" as const;
	return "muted" as const;
};

const renderTopBorder = (title: string, rightText: string, width: number, theme: Theme) => {
	const border = (s: string) => theme.fg("accent", s);
	const leftPart = `${border("╭─")} ${title} `;
	const rightPart = rightText ? ` ${rightText} ${border("─╮")}` : border("╮");
	const remaining = width - visibleWidth(leftPart) - visibleWidth(rightPart);

	if (remaining >= 1) {
		return `${leftPart}${border("─".repeat(remaining))}${rightPart}`;
	}

	const compactLeft = `${border("╭─")} ${title}`;
	const compactRight = border("─╮");
	const maxTitleWidth = Math.max(0, width - visibleWidth(border("╭─ ")) - visibleWidth(compactRight));
	const truncatedTitle = truncateToWidth(title, maxTitleWidth);
	const fill = Math.max(0, width - visibleWidth(border("╭─ ")) - visibleWidth(truncatedTitle) - visibleWidth(compactRight));
	return `${border("╭─")} ${truncatedTitle}${border("─".repeat(fill))}${compactRight}`;
};

const renderBottomBorder = (width: number, theme: Theme) => {
	const border = (s: string) => theme.fg("accent", s);
	const inner = Math.max(0, width - 2);
	return `${border("╰")}${border("─".repeat(inner))}${border("╯")}`;
};

const renderBoxRow = (content: string, innerWidth: number, theme: Theme) => {
	const border = (s: string) => theme.fg("accent", s);
	const fitted = visibleWidth(content) > innerWidth ? truncateToWidth(content, innerWidth) : content;
	const pad = Math.max(0, innerWidth - visibleWidth(fitted));
	return `${border("│")} ${fitted}${" ".repeat(pad)} ${border("│")}`;
};

const renderWrappedRows = (text: string, innerWidth: number, theme: Theme, prefix = "") => {
	const prefixWidth = visibleWidth(prefix);
	if (prefixWidth >= innerWidth) {
		return wrapTextWithAnsi(prefix + text, innerWidth).map((line) => renderBoxRow(line, innerWidth, theme));
	}
	const wrapped = wrapTextWithAnsi(text, Math.max(1, innerWidth - prefixWidth));
	const continuation = " ".repeat(prefixWidth);
	return wrapped.map((line, index) => {
		const lead = index === 0 ? prefix : continuation;
		return renderBoxRow(`${lead}${line}`, innerWidth, theme);
	});
};

const buildDecisionsList = (findings: Finding[], decisions: Record<string, Decision>) => {
	const list: Decision[] = [];
	findings.forEach((finding) => {
		const decision = decisions[finding.id];
		if (decision) list.push(decision);
	});
	return list;
};

const formatAgentHandoff = (result: TriageResult) => {
	if (result.cancelled) {
		return "User cancelled finding triage. Do not make any edits; wait for instructions.";
	}

	const findingById: Record<string, Finding> = {};
	result.findings.forEach((finding) => {
		findingById[finding.id] = finding;
	});

	const toImplement: Decision[] = [];
	const toDiscuss: Decision[] = [];
	const toIgnore: Decision[] = [];

	result.decisions.forEach((decision) => {
		if (decision.action === "implement") toImplement.push(decision);
		else if (decision.action === "discuss") toDiscuss.push(decision);
		else toIgnore.push(decision);
	});

	const sections: string[] = [];
	sections.push(
		`Triage complete (${toImplement.length} implement, ${toDiscuss.length} talk about, ${toIgnore.length} ignore).`,
	);

	if (toDiscuss.length > 0) {
		sections.push("");
		sections.push("## Talk about (discuss with the user before making changes to these)");
		toDiscuss.forEach((decision) => {
			const finding = findingById[decision.findingId];
			if (!finding) return;
			const noteSuffix = decision.note ? ` — User note: "${decision.note}"` : "";
			sections.push(`- ${finding.location} — ${finding.title}${noteSuffix}`);
		});
	}

	if (toImplement.length > 0) {
		sections.push("");
		sections.push("## Implement (apply these changes)");
		toImplement.forEach((decision) => {
			const finding = findingById[decision.findingId];
			if (!finding) return;
			const suggestionSuffix = finding.suggestion ? ` → ${finding.suggestion}` : "";
			sections.push(`- ${finding.location} — ${finding.title}${suggestionSuffix}`);
		});
	}

	if (toIgnore.length > 0) {
		sections.push("");
		sections.push("## Ignore (do not touch)");
		toIgnore.forEach((decision) => {
			const finding = findingById[decision.findingId];
			if (!finding) return;
			sections.push(`- ${finding.location} — ${finding.title}`);
		});
	}

	sections.push("");
	if (toImplement.length > 0 && toDiscuss.length > 0) {
		sections.push(
			"Proceed by implementing the items under Implement, and discuss the items under Talk about with the user (do not edit the Talk about items until agreed). Do not touch Ignored items. Do not commit, push, or flip the PR to ready unless asked.",
		);
	} else if (toImplement.length > 0) {
		sections.push(
			"Proceed by implementing the items under Implement. Do not touch Ignored items. Do not commit, push, or flip the PR to ready unless asked.",
		);
	} else if (toDiscuss.length > 0) {
		sections.push(
			"Discuss the items under Talk about with the user. Do not edit any files yet.",
		);
	} else {
		sections.push(
			"All findings were ignored. Acknowledge briefly and offer to flip the PR to ready if the user wants.",
		);
	}

	return sections.join("\n");
};

const readyForReviewTriage = (pi: ExtensionAPI) => {
	pi.registerTool({
		name: "triage_review_findings",
		label: "Review Triage",
		description:
			"Present merged ready-for-review findings one at a time in a clean interactive box so the user can choose Implement, Ignore, or Talk about it for each finding.",
		promptSnippet:
			"Present merged review findings one at a time in an interactive box for the user to implement, ignore, or discuss",
		promptGuidelines: [
			"After running the ready-for-review skill and merging the subagent reports, if there are any findings, call triage_review_findings with all merged findings (scope-check, fix-before-review, and your-call) so the user can triage them one by one.",
			"Do not call triage_review_findings when ready-for-review is run in report-only mode or when there are zero findings.",
		],
		parameters: TriageParamsSchema,
		executionMode: "sequential",

		async execute(_toolCallId, params: TriageParams, _signal, _onUpdate, ctx) {
			const findings: Finding[] = params.findings.map((finding, index) => ({
				...finding,
				id: `finding-${index + 1}`,
			}));

			if (ctx.mode !== "tui") {
				return {
					content: [{ type: "text", text: "Interactive triage requires TUI mode; present the findings as text instead." }],
					details: { scope: params.scope, findings, decisions: [], cancelled: true } as TriageResult,
				};
			}

			if (findings.length === 0) {
				return {
					content: [{ type: "text", text: "No findings to triage." }],
					details: { scope: params.scope, findings: [], decisions: [], cancelled: false } as TriageResult,
				};
			}

			const isMulti = findings.length > 1;

			const result = await ctx.ui.custom<TriageResult>(
				(tui, theme, _keybindings, done) => {
					let currentIndex = 0;
					let onSummary = false;
					let optionIndex = 0;
					let noteMode = false;
					let componentFocused = false;
					let cachedWidth: number | undefined;
					let cachedLines: string[] | undefined;
					const decisions: Record<string, Decision> = {};

					const editorTheme: EditorTheme = {
						borderColor: (s) => theme.fg("muted", s),
						selectList: {
							selectedPrefix: (t) => theme.fg("accent", t),
							selectedText: (t) => theme.fg("accent", t),
							description: (t) => theme.fg("muted", t),
							scrollInfo: (t) => theme.fg("dim", t),
							noMatch: (t) => theme.fg("warning", t),
						},
					};
					const editor = new Editor(tui, editorTheme);

					const invalidate = () => {
						cachedWidth = undefined;
						cachedLines = undefined;
					};

					const refresh = () => {
						invalidate();
						tui.requestRender();
					};

					const syncEditorFocus = () => {
						editor.focused = componentFocused && noteMode;
					};

					const finish = (cancelled: boolean) => {
						done({
							scope: params.scope,
							findings,
							decisions: buildDecisionsList(findings, decisions),
							cancelled,
						});
					};

					const goToFinding = (index: number) => {
						onSummary = false;
						currentIndex = Math.max(0, Math.min(findings.length - 1, index));
						const existing = decisions[findings[currentIndex].id];
						optionIndex = getOptionIndexForAction(existing?.action);
						noteMode = false;
						syncEditorFocus();
						refresh();
					};

					const recordDecision = (action: DecisionAction, note?: string) => {
						const finding = findings[currentIndex];
						decisions[finding.id] = {
							findingId: finding.id,
							action,
							note: note || undefined,
						};

						if (!isMulti) {
							finish(false);
							return;
						}

						const nextUndecided = getNextUndecidedIndex(findings, decisions, currentIndex);
						if (nextUndecided >= 0) {
							goToFinding(nextUndecided);
						} else {
							onSummary = true;
							noteMode = false;
							syncEditorFocus();
							refresh();
						}
					};

					const openNoteInput = () => {
						const existing = decisions[findings[currentIndex].id];
						noteMode = true;
						editor.setText(existing?.note ?? "");
						syncEditorFocus();
						refresh();
					};

					editor.onSubmit = (value) => {
						noteMode = false;
						syncEditorFocus();
						const trimmed = value.trim();
						editor.setText("");
						recordDecision("discuss", trimmed);
					};

					const handleActionChoice = (action: DecisionAction) => {
						if (action === "discuss") {
							openNoteInput();
							return;
						}
						recordDecision(action);
					};

					const handleNoteInput = (data: string) => {
						if (matchesKey(data, Key.escape)) {
							noteMode = false;
							editor.setText("");
							syncEditorFocus();
							refresh();
							return;
						}
						editor.handleInput(data);
						refresh();
					};

					const handleSummaryInput = (data: string) => {
						if (matchesKey(data, Key.enter)) {
							const missing = getNextUndecidedIndex(findings, decisions, -1);
							if (missing >= 0) {
								goToFinding(missing);
							} else {
								finish(false);
							}
							return;
						}
						if (matchesKey(data, Key.left) || matchesKey(data, Key.backspace) || matchesKey(data, Key.shift("tab"))) {
							goToFinding(findings.length - 1);
							return;
						}
						if (matchesKey(data, Key.escape)) {
							finish(true);
						}
					};

					const handleFindingInput = (data: string) => {
						if (matchesKey(data, Key.up) || data === "k") {
							optionIndex = (optionIndex - 1 + ACTION_OPTIONS.length) % ACTION_OPTIONS.length;
							refresh();
							return;
						}
						if (matchesKey(data, Key.down) || data === "j") {
							optionIndex = (optionIndex + 1) % ACTION_OPTIONS.length;
							refresh();
							return;
						}
						if (matchesKey(data, Key.enter) || data === " ") {
							handleActionChoice(ACTION_OPTIONS[optionIndex].action);
							return;
						}
						if (data === "i" || data === "1") {
							optionIndex = 0;
							handleActionChoice("implement");
							return;
						}
						if (data === "x" || data === "n" || data === "2") {
							optionIndex = 1;
							handleActionChoice("ignore");
							return;
						}
						if (data === "t" || data === "3") {
							optionIndex = 2;
							handleActionChoice("discuss");
							return;
						}
						if (isMulti && (matchesKey(data, Key.left) || matchesKey(data, Key.shift("tab")))) {
							if (currentIndex > 0) goToFinding(currentIndex - 1);
							return;
						}
						if (isMulti && (matchesKey(data, Key.right) || matchesKey(data, Key.tab))) {
							if (currentIndex < findings.length - 1) {
								goToFinding(currentIndex + 1);
							} else {
								onSummary = true;
								refresh();
							}
							return;
						}
						if (matchesKey(data, Key.escape)) {
							finish(true);
						}
					};

					const handleInput = (data: string) => {
						if (noteMode) {
							handleNoteInput(data);
							return;
						}
						if (onSummary) {
							handleSummaryInput(data);
							return;
						}
						handleFindingInput(data);
					};

					const renderProgressRight = () => {
						const pips = findings
							.map((finding, index) => {
								const isCurrent = !onSummary && index === currentIndex;
								return getDecisionSymbol(decisions[finding.id]?.action, isCurrent, theme);
							})
							.join(" ");
						const counter = onSummary
							? theme.fg("success", `${Object.keys(decisions).length}/${findings.length}`)
							: theme.fg("muted", `${currentIndex + 1}/${findings.length}`);
						return findings.length <= 12 ? `${pips}  ${counter}` : counter;
					};

					const renderSummaryBody = (innerWidth: number) => {
						const rows: string[] = [];
						const groups: Array<{ action: DecisionAction; heading: string; symbol: string; color: "success" | "warning" | "dim" }> = [
							{ action: "implement", heading: "Implement", symbol: "✓", color: "success" },
							{ action: "discuss", heading: "Talk about", symbol: "?", color: "warning" },
							{ action: "ignore", heading: "Ignore", symbol: "×", color: "dim" },
						];

						groups.forEach((group) => {
							const matching = findings.filter((f) => decisions[f.id]?.action === group.action);
							if (matching.length === 0) return;

							rows.push(renderBoxRow(theme.bold(theme.fg(group.color, `${group.heading} (${matching.length})`)), innerWidth, theme));
							matching.forEach((finding) => {
								const decision = decisions[finding.id];
								const line = `${theme.fg(group.color, group.symbol)} ${theme.fg("text", finding.location)} ${theme.fg("muted", `— ${finding.title}`)}`;
								rows.push(...renderWrappedRows(line, innerWidth, theme, "  "));
								if (decision?.note) {
									rows.push(...renderWrappedRows(theme.fg("dim", `"${decision.note}"`), innerWidth, theme, "    "));
								}
							});
							rows.push(renderBoxRow("", innerWidth, theme));
						});

						const undecidedCount = findings.length - Object.keys(decisions).length;
						if (undecidedCount > 0) {
							rows.push(
								renderBoxRow(
									theme.fg("warning", `${undecidedCount} finding${undecidedCount === 1 ? "" : "s"} still undecided — press Enter to jump to next`),
									innerWidth,
									theme,
								),
							);
							rows.push(renderBoxRow("", innerWidth, theme));
						}

						rows.push(renderBoxRow(theme.fg("dim", "─".repeat(innerWidth)), innerWidth, theme));
						rows.push(renderBoxRow("", innerWidth, theme));
						const footerHint = undecidedCount > 0
							? "Enter jump to undecided · ← review choices · Esc cancel"
							: "Enter confirm · ← review choices · Esc cancel";
						rows.push(renderBoxRow(theme.fg("dim", footerHint), innerWidth, theme));
						return rows;
					};

					const renderFindingBody = (innerWidth: number) => {
						const finding = findings[currentIndex];
						const existing = decisions[finding.id];
						const rows: string[] = [];

						const categoryLabel = theme.bold(theme.fg(getCategoryColor(finding.category), CATEGORY_LABELS[finding.category]));
						const existingBadge = existing ? `  ${getDecisionBadge(existing.action, theme)}` : "";
						rows.push(renderBoxRow(`${categoryLabel}${existingBadge}`, innerWidth, theme));

						const skillsText = finding.skills && finding.skills.length > 0
							? `  ${theme.fg("dim", `(${finding.skills.join(", ")})`)}`
							: "";
						rows.push(...renderWrappedRows(`${theme.bold(theme.fg("accent", finding.location))}${skillsText}`, innerWidth, theme));
						rows.push(renderBoxRow("", innerWidth, theme));

						rows.push(...renderWrappedRows(theme.fg("text", finding.title), innerWidth, theme));

						if (finding.detail) {
							rows.push(renderBoxRow("", innerWidth, theme));
							rows.push(...renderWrappedRows(theme.fg("muted", finding.detail), innerWidth, theme));
						}

						if (finding.suggestion) {
							rows.push(renderBoxRow("", innerWidth, theme));
							rows.push(...renderWrappedRows(theme.fg("accent", finding.suggestion), innerWidth, theme, theme.fg("accent", "→ ")));
						}

						rows.push(renderBoxRow("", innerWidth, theme));
						rows.push(renderBoxRow(theme.fg("dim", "─".repeat(innerWidth)), innerWidth, theme));
						rows.push(renderBoxRow("", innerWidth, theme));

						if (noteMode) {
							rows.push(renderBoxRow(theme.fg("muted", "Note or question (optional — Enter to continue):"), innerWidth, theme));
							const editorLines = editor.render(Math.max(1, innerWidth));
							editorLines.forEach((line) => {
								rows.push(renderBoxRow(line, innerWidth, theme));
							});
							rows.push(renderBoxRow("", innerWidth, theme));
							rows.push(renderBoxRow(theme.fg("dim", "Enter save · Esc back"), innerWidth, theme));
							return rows;
						}

						ACTION_OPTIONS.forEach((opt, index) => {
							const isSelected = index === optionIndex;
							const pointer = isSelected ? theme.fg("accent", "› ") : "  ";
							const keyTag = theme.fg(isSelected ? "accent" : "dim", `[${opt.key}]`);
							const label = isSelected ? theme.bold(theme.fg("accent", opt.label)) : theme.fg("text", opt.label);
							const desc = theme.fg("muted", `  ${opt.description}`);
							rows.push(renderBoxRow(`${pointer}${keyTag} ${label}${desc}`, innerWidth, theme));
						});

						rows.push(renderBoxRow("", innerWidth, theme));
						const navHint = isMulti
							? "↑↓ choose · i/x/t quick pick · ←→ prev/next · Esc cancel"
							: "↑↓ choose · i/x/t quick pick · Enter confirm · Esc cancel";
						rows.push(renderBoxRow(theme.fg("dim", navHint), innerWidth, theme));
						return rows;
					};

					const render = (width: number) => {
						if (cachedLines && cachedWidth === width) return cachedLines;

						const boxWidth = Math.max(20, width);
						const innerWidth = Math.max(1, boxWidth - 4);
						const titleText = onSummary
							? theme.bold(theme.fg("accent", "Ready for Review · Summary"))
							: theme.bold(theme.fg("accent", "Ready for Review"));

						const lines: string[] = [];
						lines.push(renderTopBorder(titleText, renderProgressRight(), boxWidth, theme));
						lines.push(renderBoxRow("", innerWidth, theme));

						if (params.scope) {
							lines.push(...renderWrappedRows(theme.fg("dim", params.scope), innerWidth, theme));
							lines.push(renderBoxRow("", innerWidth, theme));
						}

						const bodyRows = onSummary ? renderSummaryBody(innerWidth) : renderFindingBody(innerWidth);
						lines.push(...bodyRows);
						lines.push(renderBottomBorder(boxWidth, theme));

						cachedWidth = width;
						cachedLines = lines;
						return lines;
					};

					return {
						get focused() {
							return componentFocused;
						},
						set focused(value: boolean) {
							componentFocused = value;
							syncEditorFocus();
						},
						render,
						handleInput,
						invalidate,
					};
				},
				{
					blocked: { kind: "question", message: "Triage ready-for-review findings" },
				},
			);

			return {
				content: [{ type: "text", text: formatAgentHandoff(result) }],
				details: result,
			};
		},

		renderCall(args, theme) {
			const count = Array.isArray(args.findings) ? args.findings.length : 0;
			const label = `${theme.fg("toolTitle", theme.bold("triage_review_findings"))} ${theme.fg("muted", `${count} finding${count === 1 ? "" : "s"}`)}`;
			return new Text(label, 0, 0);
		},

		renderResult(result, { expanded }, theme, context) {
			const details = result.details as TriageResult | undefined;
			if (!details) {
				const fallback = result.content[0];
				return new Text(fallback?.type === "text" ? fallback.text : "", 0, 0);
			}

			if (details.cancelled) {
				return new Text(theme.fg("warning", "Triage cancelled"), 0, 0);
			}

			let implementCount = 0;
			let discussCount = 0;
			let ignoreCount = 0;
			details.decisions.forEach((d) => {
				if (d.action === "implement") implementCount++;
				else if (d.action === "discuss") discussCount++;
				else ignoreCount++;
			});

			const parts: string[] = [];
			if (implementCount > 0) parts.push(theme.fg("success", `${implementCount} implement`));
			if (discussCount > 0) parts.push(theme.fg("warning", `${discussCount} talk about`));
			if (ignoreCount > 0) parts.push(theme.fg("dim", `${ignoreCount} ignore`));

			const summaryText = parts.length > 0 ? parts.join(theme.fg("dim", " · ")) : theme.fg("muted", "no findings");
			let output = `${theme.fg("success", "✓")} Triaged ${details.findings.length}: ${summaryText}`;

			if (!expanded && details.decisions.length > 0) {
				output += ` ${theme.fg("dim", `(${context.keyHint("app.tools.expand", "to expand")})`)}`;
			}

			if (expanded && details.decisions.length > 0) {
				const findingById: Record<string, Finding> = {};
				details.findings.forEach((f) => {
					findingById[f.id] = f;
				});
				details.decisions.forEach((decision) => {
					const finding = findingById[decision.findingId];
					if (!finding) return;
					const badge = getDecisionBadge(decision.action, theme);
					output += `\n  ${badge}  ${theme.fg("text", finding.location)} ${theme.fg("muted", `— ${finding.title}`)}`;
					if (decision.note) {
						output += `\n      ${theme.fg("dim", `"${decision.note}"`)}`;
					}
				});
			}

			return new Text(output, 0, 0);
		},
	});
};

export default readyForReviewTriage;
