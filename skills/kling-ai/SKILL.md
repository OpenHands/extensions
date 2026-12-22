---
name: kling-ai
description: Generate and edit AI images, videos, synchronized audio, and reusable Elements with KLING AI Official Remote MCP (Global kling.ai/mcp/plugin and China Mainland klingai.com/mcp/plugin), including Kling 4.5 Preview, Image 4.0, Omni-Ref, Motion Control, and Audio 1.0.
triggers:
  - kling
  - kling ai
  - klingai
  - kling 4.5 preview
  - kling video
  - kling image
  - kling audio
  - 可灵
---

# KLING AI

Use KLING AI's official hosted Remote MCP servers (Streamable HTTP + OAuth 2.1 PKCE + Dynamic Client Registration, zero static API keys required) to plan, generate, edit, and retrieve multimodal creative media.

## Regional Endpoints

Global and China Mainland accounts, credits, assets, and tasks are separate. Connect only to the region matching the user's account:

| Region | Remote MCP Endpoint | Official Guide | Official Plugin / CLI |
| --- | --- | --- | --- |
| Global (`kling.ai`) | `https://kling.ai/mcp/plugin` | https://kling.ai/app/mcp/guide | `@klingai/plugin-global` · `https://github.com/klingai-tech/claude-plugin` |
| China Mainland (`klingai.com`) | `https://klingai.com/mcp/plugin` | https://klingai.com/app/mcp/guide | `@klingai/plugin-cn` · `https://github.com/klingai-tech/claude-plugin-cn` |

## Capabilities

- **Video Generation & Editing:** `text_to_video`, `image_to_video`, `omni_ref_video`, `motion_control`, `draft_to_final_video` — including **Kling 4.5 Preview** (`kling-video-v4_5_preview` with 480p Draft to 1080p Final upgrade when listed in live `who_am_i`), Kling 4.0, and Kling 4.0 Flash.
- **Image Generation & Editing:** `text_to_image`, `image_to_image` (Kling Image 4.0).
- **Audio & Voices:** `text_to_audio`, `audio_edit`, voice management (Kling Audio 1.0).
- **Reusable Elements & Tasks:** `element_list`, `element_create`, `element_update`, `element_delete`, `file_upload`, `query_tasks`, `query_membership_and_credits`, `who_am_i`, `skill_catalog`.

## Workflow Rules

1. **Prompt-only requests:** If the user only asks for prompts or storyboards, deliver text directly without calling generation or credit-checking tools.
2. **Discover live capabilities first:** Before preparing any generation or edit, call `who_am_i` on the connected regional server and use only models, resolutions, durations, and input slots returned in `availableModels`. Do not pre-block `kling-video-v4_5_preview` locally; rely strictly on live `who_am_i`.
3. **Confirm billable parameters & check balance:** Image, video (including `draft_to_final_video`), motion, and audio generations spend credits. Confirm the tool, model, prompt summary, duration/resolution, aspect ratio, output count, and reference roles with the user, call `query_membership_and_credits`, and submit each approved intent at most once.
4. **Poll asynchronously by `generationId`:** Generation tools return a `generationId`. Poll `query_tasks` using that `generationId` at the permitted interval until terminal success or failure, and return the resulting media URLs once ready.
5. **Membership-tier gating:** If live `who_am_i` omits or server gating rejects a tier-restricted setting (e.g., `1080p`, `30s+`, or `draft_to_final_video` for a non-member), explain the tier limit clearly and offer either membership upgrade on the regional portal or proceeding with a live-supported setting/model (such as `480p`/`10s` or Kling 4.0) upon confirmation.
