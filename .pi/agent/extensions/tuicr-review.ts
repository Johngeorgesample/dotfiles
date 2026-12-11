import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { resolve } from "node:path";

export default function (pi: ExtensionAPI) {
  pi.registerCommand("review", {
    description: "Review changes interactively with tuicr (optional: revision and directory)",
    handler: async (args, ctx) => {
      if (ctx.mode !== "tui") {
        ctx.ui.notify("/review requires an interactive terminal", "error");
        return;
      }

      let dir = ctx.cwd;
      let revisions: string | undefined;
      for (const part of args.trim().split(/\s+/).filter(Boolean)) {
        const path = resolve(ctx.cwd, part);
        try {
          if (statSync(path).isDirectory()) {
            dir = path;
            continue;
          }
        } catch { /* Not a directory; treat as a revision. */ }
        revisions = part;
      }

      const repo = spawnSync("git", ["rev-parse", "--is-inside-work-tree"], { cwd: dir, encoding: "utf8" });
      if (repo.status !== 0 || repo.stdout.trim() !== "true") {
        ctx.ui.notify(`Not a git working tree: ${dir}`, "error");
        return;
      }

      const argv = ["--stdout", "--no-update-check", ...(revisions ? ["-r", revisions] : [])];
      let result: ReturnType<typeof spawnSync> | undefined;
      await ctx.ui.custom<void>((tui, _theme, _keys, done) => {
        tui.stop();
        try {
          result = spawnSync("tuicr", argv, {
            cwd: dir,
            stdio: ["inherit", "pipe", "inherit"],
            maxBuffer: 10 * 1024 * 1024,
          });
        } finally {
          tui.start();
          tui.requestRender(true);
          done();
        }
        return { render: () => [], invalidate: () => {} };
      });

      if (result?.error || result?.status !== 0) {
        ctx.ui.notify(`tuicr failed: ${result?.error?.message ?? `exit ${result?.status}`}`, "error");
        return;
      }
      const comments = result.stdout?.toString().trim();
      if (comments) {
        pi.sendUserMessage(`Here is my code review from tuicr. Please address these comments:\n\n${comments}`);
      } else {
        ctx.ui.notify("No comments exported. Press y in tuicr to export before quitting.", "info");
      }
    },
  });
}
