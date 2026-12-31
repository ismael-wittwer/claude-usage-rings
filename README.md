# Usage rings

A panel beside the chat in Claude Code: today's share of the weekly limit as a ring, how much of the day has passed, when the limit runs out, and graphs by hour, model and project.

Each person sees their own numbers. A script reads the Claude Code logs on your computer and asks Claude Code for your plan limit (`claude -p /usage`, which costs no tokens). Nothing else is sent anywhere. It keeps its files in `claude-usage-rings` in your user folder.

The split by day, model and project is an estimate, weighted by API list prices. The weekly percentage is what Claude Code reports.

## Needs

- Claude Code, signed in with a Claude plan, with the `claude` command available
- Python 3

## Install

In the desktop app: click + next to the prompt box, then Plugins, Add marketplace with `ismael-wittwer/claude-usage-rings`, then Add plugin.

In a terminal session:

    /plugin install usage-rings --marketplace ismael-wittwer/claude-usage-rings

Start a new session afterwards. `/usage-rings` brings the panel back if you close it.
