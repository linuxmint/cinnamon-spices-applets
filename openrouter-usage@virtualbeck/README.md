# OpenRouter Usage

Shows today's [OpenRouter](https://openrouter.ai) spend and your remaining credit in the panel. Hover or click for the monthly total, key limit and budget.

## Setup

1. Create an API key at https://openrouter.ai/settings/keys (organization accounts need a management key or one created by an admin)
2. Save it to `~/.config/openrouter/key`
3. Make the file private: `chmod 600 ~/.config/openrouter/key`

The file path, refresh interval, decimal places and panel label can be changed in the applet's settings.

## Privacy

The key is only read from that file and only sent to `openrouter.ai`. "Today" follows OpenRouter's UTC day.
