import type { SelectorOverrides, SelectorRegistry } from './types.js';

export const DEFAULT_SELECTOR_REGISTRY: SelectorRegistry = {
  projects_tab: {
    key: 'projects_tab',
    description: 'Projects tab on the Flow home page that reveals New project and saved projects',
    required: false,
    strategies: [
      { type: 'role', role: 'tab', nameRegex: '项目|projects' },
      { type: 'css', value: 'button[role="tab"]:has-text("项目"), button[role="tab"]:has-text("Projects")' },
    ],
  },
  new_project_button: {
    key: 'new_project_button',
    description: 'Button that creates a new Google Flow project from the workspace landing view',
    required: false,
    strategies: [
      { type: 'role', role: 'button', nameRegex: 'new project|create project|新建项目|创建项目' },
      { type: 'text', value: 'New project', exact: false },
      { type: 'css', value: 'button[aria-label*="New project" i], a[href*="/project/"]' },
    ],
  },
  flow_agent_toggle: {
    key: 'flow_agent_toggle',
    description: 'Flow Agent mode switch inside a project composer (must be toggled off for direct generation controls)',
    required: false,
    strategies: [
      { type: 'css', value: 'button.switch.checked' },
      { type: 'css', value: 'button.switch[aria-label*="Flow 智能体"].checked, button.switch[aria-label*="Flow Agent" i].checked' },
    ],
  },
  composer_model_menu: {
    key: 'composer_model_menu',
    description: 'Direct-mode settings / model button opening the Image / Video preferences panel',
    required: false,
    strategies: [
      { type: 'css', value: 'button.settings-trigger-button' },
      { type: 'role', role: 'button', nameRegex: '设置触发器|settings trigger|choose model|select model|选择模型' },
      { type: 'css', value: 'button[aria-haspopup="menu"]:not([aria-label*="更多"]):not([aria-label*="More" i]):not([aria-label*="设置"])' },
    ],
  },
  composer_panel: {
    key: 'composer_panel',
    description: 'Open composer model and workflow preferences overlay',
    required: false,
    strategies: [
      { type: 'css', value: '.cdk-overlay-pane:has(button[role="radio"])' },
      { type: 'css', value: '[role="menu"], [role="dialog"], [data-radix-popper-content-wrapper], .cdk-overlay-pane' },
    ],
  },
  mode_selector: {
    key: 'mode_selector',
    description: 'Workflow mode selector dropdown or segmented control (Text to Video, Frames, Ingredients, Image)',
    required: false,
    strategies: [
      { type: 'role', role: 'combobox', nameRegex: 'text to video|frames to video|ingredients|create image|模式|文生视频' },
      { type: 'role', role: 'button', nameRegex: 'text to video|frames to video|ingredients to video|create image|文生视频|图生视频|生成图片' },
      { type: 'css', value: '[data-testid*="mode"], [aria-haspopup="listbox"], [aria-haspopup="menu"]' },
    ],
  },
  mode_text_to_video: {
    key: 'mode_text_to_video',
    description: 'Option selecting Text to Video workflow',
    required: false,
    strategies: [
      { type: 'role', role: 'option', nameRegex: 'text to video|文生视频' },
      { type: 'role', role: 'menuitem', nameRegex: 'text to video|文生视频' },
      { type: 'role', role: 'tab', nameRegex: 'text to video|文生视频' },
      { type: 'text', value: 'Text to Video', exact: false },
    ],
  },
  mode_frames_to_video: {
    key: 'mode_frames_to_video',
    description: 'Option selecting Frames to Video workflow',
    required: false,
    strategies: [
      { type: 'role', role: 'option', nameRegex: 'frames to video|首尾帧|帧转视频' },
      { type: 'role', role: 'menuitem', nameRegex: 'frames to video|首尾帧|帧转视频' },
      { type: 'role', role: 'tab', nameRegex: 'frames to video|首尾帧|帧转视频' },
      { type: 'text', value: 'Frames to Video', exact: false },
    ],
  },
  mode_ingredients_to_video: {
    key: 'mode_ingredients_to_video',
    description: 'Option selecting Ingredients to Video workflow',
    required: false,
    strategies: [
      { type: 'role', role: 'option', nameRegex: 'ingredients to video|素材转视频|参考素材' },
      { type: 'role', role: 'menuitem', nameRegex: 'ingredients to video|素材转视频|参考素材' },
      { type: 'role', role: 'tab', nameRegex: 'ingredients to video|素材转视频|参考素材' },
      { type: 'text', value: 'Ingredients to Video', exact: false },
    ],
  },
  mode_create_image: {
    key: 'mode_create_image',
    description: 'Option selecting Create Image workflow',
    required: false,
    strategies: [
      { type: 'role', role: 'option', nameRegex: 'create image|image|生成图片|文生图' },
      { type: 'role', role: 'menuitem', nameRegex: 'create image|image|生成图片|文生图' },
      { type: 'role', role: 'tab', nameRegex: 'create image|images|生成图片|图片' },
      { type: 'text', value: 'Create Image', exact: false },
    ],
  },
  prompt_input: {
    key: 'prompt_input',
    description: 'Main prompt input field inside the Flow composer',
    required: true,
    strategies: [
      { type: 'css', value: 'div.ProseMirror[role="textbox"][contenteditable="true"]' },
      { type: 'css', value: 'div.ProseMirror[contenteditable="true"]' },
      { type: 'css', value: 'textarea#PINHOLE_TEXT_AREA_ELEMENT_ID' },
      { type: 'css', value: '[contenteditable="true"][data-slate-editor="true"]' },
      { type: 'css', value: 'textarea[placeholder*="Generate" i], textarea[placeholder*="Describe" i], textarea[placeholder*="prompt" i], textarea[placeholder*="描述" i]' },
      { type: 'role', role: 'textbox', nameRegex: 'prompt|describe|generate|创作|视频|描述' },
      { type: 'css', value: 'textarea:not([disabled]), [contenteditable="true"][role="textbox"]' },
    ],
  },
  submit_button: {
    key: 'submit_button',
    description: 'Primary submit / generate trigger in the Flow composer',
    required: true,
    strategies: [
      { type: 'css', value: 'button.generate-icon-button[type="submit"]' },
      { type: 'css', value: 'button[type="submit"][aria-label*="开始生成"], button[type="submit"][aria-label*="Generate" i], button[type="submit"][aria-label*="Create" i]' },
      { type: 'role', role: 'button', nameRegex: '^create$|^generate$|^submit$|^send$|^开始生成$|^生成$|^创建$|^发送$' },
      { type: 'css', value: 'button[type="submit"]:not([disabled]), button[aria-label*="Generate" i], button[aria-label*="Create" i]' },
      { type: 'xpath', value: '//button[not(contains(normalize-space(.),"查看全部")) and (.//*[contains(text(),"arrow_forward")] or contains(translate(normalize-space(.),"CREATEGN","creategn"),"generate") or contains(translate(normalize-space(.),"CREATEGN","creategn"),"create"))]' },
    ],
  },
  settings_button: {
    key: 'settings_button',
    description: 'Composer settings popover button (model, aspect ratio, outputs per prompt)',
    required: false,
    strategies: [
      { type: 'css', value: 'button.settings-trigger-button' },
      { type: 'role', role: 'button', nameRegex: '设置触发器|settings trigger|tune|options|参数' },
      { type: 'css', value: 'button[aria-label*="Settings" i], button[aria-label*="Tune" i]' },
    ],
  },
  aspect_ratio_control: {
    key: 'aspect_ratio_control',
    description: 'Aspect ratio dropdown or toggle (16:9 Landscape / 9:16 Portrait / 1:1)',
    required: false,
    strategies: [
      { type: 'css', value: 'button.aspect-ratio-menu-trigger' },
      { type: 'role', role: 'combobox', nameRegex: 'aspect ratio|landscape|portrait|16:9|9:16|宽高比|画幅|比例' },
      { type: 'role', role: 'button', nameRegex: 'aspect ratio|landscape|portrait|16:9|9:16|宽高比|画幅|比例' },
      { type: 'css', value: '[data-testid*="aspect"], [aria-label*="Aspect" i], [aria-label*="宽高比"]' },
    ],
  },
  model_control: {
    key: 'model_control',
    description: 'Model selector inside Flow settings (Omni 1.2 Flash / Veo 3.1 / Nano Banana 3)',
    required: false,
    strategies: [
      { type: 'css', value: '.cdk-overlay-pane button[aria-haspopup="menu"]:not(.aspect-ratio-menu-trigger)' },
      { type: 'role', role: 'button', nameRegex: '选择模型系列|select model|model family|omni|veo|imagen|nano banana|模型' },
      { type: 'role', role: 'combobox', nameRegex: 'model|omni|veo|imagen|nano banana|模型' },
      { type: 'css', value: '[data-testid*="model"], [aria-label*="Model" i], [aria-label*="选择模型"]' },
    ],
  },
  output_count_control: {
    key: 'output_count_control',
    description: 'Outputs per prompt selector (1 to 4)',
    required: false,
    strategies: [
      { type: 'role', role: 'combobox', nameRegex: 'outputs per prompt|outputs|count|数量' },
      { type: 'role', role: 'button', nameRegex: 'outputs per prompt|outputs|count|数量' },
    ],
  },
  file_upload_input: {
    key: 'file_upload_input',
    description: 'File input element used for uploading frames or ingredients',
    required: false,
    strategies: [
      { type: 'css', value: 'input[type="file"][accept*="image" i]' },
      { type: 'css', value: 'input[type="file"]' },
    ],
  },
  upload_media_button: {
    key: 'upload_media_button',
    description: 'Upload media button inside the Flow asset picker overlay',
    required: false,
    strategies: [
      { type: 'css', value: '.cdk-overlay-pane button.sidebar-upload-btn' },
      { type: 'role', role: 'button', nameRegex: '上传媒体|upload media|upload file' },
    ],
  },
  start_frame_trigger: {
    key: 'start_frame_trigger',
    description: 'Add start frame trigger for Frames to Video',
    required: false,
    strategies: [
      { type: 'css', value: 'button.empty-chip:has-text("开始"), button.empty-chip:has-text("Start")' },
      { type: 'role', role: 'button', nameRegex: '^开始$|^start$|start frame|first frame|add frame|首帧|开始帧' },
      { type: 'text', value: 'Start frame', exact: false },
      { type: 'css', value: '[data-testid*="start-frame"], [aria-label*="start frame" i]' },
    ],
  },
  end_frame_trigger: {
    key: 'end_frame_trigger',
    description: 'Add end frame trigger for Frames to Video',
    required: false,
    strategies: [
      { type: 'css', value: 'button.empty-chip:has-text("结束"), button.empty-chip:has-text("End")' },
      { type: 'role', role: 'button', nameRegex: '^结束$|^end$|end frame|last frame|尾帧|结束帧' },
      { type: 'text', value: 'End frame', exact: false },
      { type: 'css', value: '[data-testid*="end-frame"], [aria-label*="end frame" i]' },
    ],
  },
  ingredient_trigger: {
    key: 'ingredient_trigger',
    description: 'Add ingredient / reference asset button for Ingredients to Video',
    required: false,
    strategies: [
      { type: 'css', value: 'button.add-menu-trigger' },
      { type: 'role', role: 'button', nameRegex: '在提示框中添加素材|add ingredient|add to prompt|add asset|添加素材|上传参考' },
      { type: 'css', value: '[data-testid*="ingredient"], [aria-label*="ingredient" i]' },
    ],
  },
  download_button: {
    key: 'download_button',
    description: 'Native download button on generated video or image card',
    required: false,
    strategies: [
      { type: 'role', role: 'button', nameRegex: 'download|export|下载|导出' },
      { type: 'css', value: 'a[download], button.download-button, button[aria-label*="Download" i], button[aria-label*="下载"]' },
    ],
  },
  result_video: {
    key: 'result_video',
    description: 'Generated video element or video grid card rendered in the Flow workspace',
    required: false,
    strategies: [
      { type: 'css', value: 'video[src], video source[src], flow-grid-tile-container:has(button:has-text("play_circle")) img[src], flow-grid-tile-container:has(mat-icon:has-text("play_circle")) img[src]' },
      { type: 'css', value: 'video' },
    ],
  },
  result_image: {
    key: 'result_image',
    description: 'Generated high-resolution image element rendered in the Flow workspace',
    required: false,
    strategies: [
      { type: 'css', value: 'flow-grid-tile-container:not(:has(button:has-text("play_circle"))):not(:has(mat-icon:has-text("play_circle"))):not(:has(video)) img[src]' },
      { type: 'css', value: 'img[src*="googleusercontent"], img[src*="storage.googleapis.com"], img[src^="blob:"]' },
      { type: 'css', value: 'main img[src]' },
    ],
  },
  error_toast: {
    key: 'error_toast',
    description: 'Policy refusal or generation error toast/alert',
    required: false,
    strategies: [
      { type: 'role', role: 'alert' },
      { type: 'css', value: '[role="status"][aria-live="assertive"], [data-testid*="toast"], [data-testid*="error"]' },
    ],
  },
  quota_banner: {
    key: 'quota_banner',
    description: 'Credits or generation quota warning banner',
    required: false,
    strategies: [
      { type: 'text', value: 'out of credits', exact: false },
      { type: 'text', value: 'credit limit', exact: false },
      { type: 'text', value: '配额已用完', exact: false },
    ],
  },
  login_indicator: {
    key: 'login_indicator',
    description: 'Sign-in button or landing CTA indicating the browser session is logged out',
    required: false,
    strategies: [
      { type: 'role', role: 'button', nameRegex: 'sign in|log in|create with (?:google )?flow|登录|登入' },
      { type: 'role', role: 'link', nameRegex: 'sign in|log in|登录' },
      { type: 'css', value: 'a[href^="https://accounts.google.com/ServiceLogin"]' },
    ],
  },
  verification_challenge: {
    key: 'verification_challenge',
    description: 'Visible human verification, reCAPTCHA, or 2FA prompt requiring manual user action',
    required: false,
    strategies: [
      { type: 'css', value: 'iframe[src*="recaptcha"], iframe[title*="recaptcha" i], #captcha-form' },
      { type: 'text', value: 'verify you are human', exact: false },
      { type: 'text', value: 'Verify it’s you', exact: false },
    ],
  },
};

export function mergeSelectorRegistry(
  base: SelectorRegistry,
  overrides?: SelectorOverrides | null
): SelectorRegistry {
  const merged: SelectorRegistry = {};
  for (const [key, chain] of Object.entries(base)) {
    merged[key] = {
      ...chain,
      strategies: [...chain.strategies],
    };
  }
  if (!overrides) {
    return merged;
  }
  for (const [key, strategies] of Object.entries(overrides)) {
    if (!Array.isArray(strategies) || strategies.length === 0) {
      continue;
    }
    const existing = merged[key];
    merged[key] = existing
      ? { ...existing, strategies: [...strategies] }
      : {
          key,
          description: `Custom selector override for ${key}`,
          required: false,
          strategies: [...strategies],
        };
  }
  return merged;
}
