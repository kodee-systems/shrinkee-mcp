# Shrinkee plugin for Claude Code

Optimizes, converts and resizes the images of your project: make them smaller, make thumbnails, convert HEIC. The originals are never changed.

```
/plugin marketplace add kodee-systems/shrinkee-mcp
/plugin install shrinkee@shrinkee
```

Then ask: "Optimize all images in public/ to WebP, at most 1600 px wide."

## What runs

The plugin starts one local MCP server with `npx -y @shrinkee/mcp@0.1.2`: the package [`@shrinkee/mcp`](https://www.npmjs.com/package/@shrinkee/mcp) in exactly this version, downloaded from npm. It works in your project folder (Claude Code names it in `CLAUDE_PROJECT_DIR`) and refuses home folders, drive roots and system folders. The plugin also brings a skill, text that tells the assistant when to use the tools. There are no hooks and no telemetry.

## What is sent where

The pictures you ask the assistant to process, and your API key, go over HTTPS to `https://api.shrinkee.com`. The API does not store the pictures. Listing a folder and planning a job send nothing. Claude Code asks for your key once and keeps it in its credential store.

## What it costs

100 images a month free, no card. After that from 5 USD a month, 2.95 USD per 1,000 images: [pricing](https://shrinkee.com/pricing).

[Privacy](https://shrinkee.com/privacy) · [Terms](https://shrinkee.com/terms) · [README of the server](../README.md)
