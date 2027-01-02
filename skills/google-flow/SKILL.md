---
name: google-flow
description: Call Google Flow (flow.google.com) via the local google-flow MCP server to generate Veo videos (Text to Video, Frames to Video, Ingredients to Video) and Imagen / Nano Banana images, manage local downloads, and diagnose DOM selectors.
---

# Google Flow Bridge Skill

Use this skill when the user wants to invoke Google Flow directly for video or image generation.

## Standard Workflow

1. Check session readiness with `flow_status`.
2. If the browser profile is stopped, call `flow_launch` to open the isolated Edge or Chrome window pointing at Google Flow.
3. If `flow_status` or `flow_launch` reports `needs_login` or `needs_verification`, tell the user to sign in or complete verification directly in the visible browser window. Never attempt to bypass authentication or CAPTCHA.
4. Submit generation jobs with `flow_create_task`:
   - `text_to_video`: prompt plus optional `model`, `aspectRatio`, `outputCount`.
   - `frames_to_video`: prompt plus `inputs.startFramePath` and optional `inputs.endFramePath`.
   - `ingredients_to_video`: prompt plus `inputs.ingredientPaths`.
   - `create_image`: prompt plus optional `aspectRatio` and `outputCount`.
5. Poll or wait via `flow_get_task`. When `status` is `needs_user_action`, inform the user and wait until they finish the browser prompt, then call `flow_control_task` with `action: "resume"`.
6. When `status` is `succeeded`, return the verified local file paths from `assets` and report any metadata from the asset sidecar.
7. Optional local visible Gemini logo removal runs automatically when enabled (or can be triggered/reverted on demand with `flow_remove_logo`), always preserving the original file on disk.

## Selector Recovery

If Google Flow updates its web layout and a task fails with `SELECTOR_NOT_FOUND`:

1. Call `flow_inspect_dom` to inspect matched and missing selectors alongside visible interactive controls.
2. Call `flow_patch_selectors` with updated fallback strategies and `validate: true`.
3. Check the task log and Flow project first. Only retry when the earlier attempt clearly stopped before submission. If submission is uncertain, check for an existing result before creating another job.
