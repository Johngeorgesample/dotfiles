# John-George Sample's dot files

I don't have a handy way to install these yet, but feel free to poke around.

## Ghostty

To install the Ghostty config on macOS:

```sh
mkdir -p "$HOME/Library/Application Support/com.mitchellh.ghostty"
cp ghostty/config "$HOME/Library/Application Support/com.mitchellh.ghostty/config"
```
## Karabiner

To install the Karabiner-Elements config (back up any existing one first):

```sh
mkdir -p ~/.config/karabiner
cp karabiner/karabiner.json ~/.config/karabiner/karabiner.json
```

The rules target a Logitech MX Master and call `/Users/jg/ideas/bin/toggle-ideas` and Handy; adjust those paths on other machines.

## Pi

To set up Pi on a new machine (from this repo's root):

1. Install Node.js 22.19+ and Pi: `npm install -g --ignore-scripts @earendil-works/pi-coding-agent`.
2. Back up any existing `~/.pi/agent/settings.json` and `~/.pi/agent/models.json` before replacing them, then copy the tracked configuration:
   ```sh
   mkdir -p ~/.pi/agent/extensions ~/.pi/agent/themes
   cp .pi/agent/settings.json .pi/agent/models.json .pi/agent/zsh-with-aliases ~/.pi/agent/
   cp .pi/agent/extensions/*.ts ~/.pi/agent/extensions/
   cp .pi/agent/themes/catppuccin-macchiato.json ~/.pi/agent/themes/
   ```
3. Run `pi update --extensions` to install/reconcile the packages declared in `settings.json`.
4. Start `pi`, run `/login` for your provider, and use `/model` to select an available model if the configured `google-vertex` / `gemini-4-neon` isn't available. Run `/reload` if Pi was already open when you copied the files.

Tracked extensions include a custom token/cost footer (`token-footer.ts`), terminal bell on completion (`done-sound.ts`), interactive `ready-for-review` triage (`ready-for-review-triage.ts`), tmux status reporting (`tmux-agent-status.ts`), and `/review` via [`tuicr`](https://github.com/agavra/tuicr) (`tuicr-review.ts`).

This is a partial setup, not a full agent backup: custom skills, MCP servers, global instructions, credentials (`auth.json`), sessions, and caches are not tracked. The `skills` entries in `settings.json` only filter paths on the original machine; they do not install skills. The shell wrapper starts interactive zsh to load aliases from `~/.zshrc`; it assumes zsh is installed at `/bin/zsh`.

## tmux agent status

The status bar shows Pi/Claude state (`…` working, `✓` done with no background tasks still running, `!` waiting), a running shell command (including expanded aliases), or the directory at a prompt. Command arguments may be visible in the status bar; avoid putting secrets on command lines.

From this repo's root, back up existing configs before replacing or merging them:

```sh
cp tmux.conf ~/.tmux.conf
cp zshrc ~/.zshrc
mkdir -p ~/.local/bin ~/.pi/agent/extensions
install -m 755 bin/tmux-agent-status ~/.local/bin/tmux-agent-status
install -m 755 bin/tmux-agent-picker ~/.local/bin/tmux-agent-picker
install -m 755 bin/tmux-agent-prompt ~/.local/bin/tmux-agent-prompt
cp .pi/agent/extensions/tmux-agent-status.ts ~/.pi/agent/extensions/
```

Merge each event in `claude/tmux-hooks.json` into `~/.claude/settings.json`'s `hooks` object, **appending** to existing event arrays (do not replace other hooks). Also copy its `statusLine` (it prints nothing; it only passes the `/rename` name to tmux), or if you already have a status line command, pipe its stdin through `tmux-agent-status title` too. Start new Pi/Claude sessions and new zsh shells inside tmux; reload tmux with `tmux source-file ~/.tmux.conf`.

With [fzf](https://github.com/junegunn/fzf) installed, press tmux prefix then `a` for a cross-session picker of agents waiting (`!`) or done (`✓`). Enter jumps to that pane; waiting agents appear first.

Renaming a Claude session with `/rename` relabels its tab and its picker entry.

Right-click a Claude window's tab in the status bar to see the last prompt you sent it (requires [jq](https://jqlang.org)). Alt-right-click still opens tmux's window menu.

## Lazygit theme

To use the Catppuccin Macchiato theme in `lazygit.yml`, install lazygit and link the config from this repository's root:

```sh
mkdir -p ~/.config/lazygit
ln -s "$PWD/lazygit.yml" ~/.config/lazygit/config.yml
```

Back up or remove an existing `~/.config/lazygit/config.yml` first. Run `lazygit` to see the theme.

## Rex

To install the Rex key bindings (back up any existing one first):

```sh
mkdir -p ~/.config/rex
cp rex/init.lua ~/.config/rex/init.lua
rex config reload
```
