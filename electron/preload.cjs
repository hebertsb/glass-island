const { contextBridge, ipcRenderer, webUtils } = require("electron");

const api = {
  set_ignore_mouse: (ignore) => ipcRenderer.invoke("island:set-ignore-mouse", ignore),
  set_position: (anchor, customX, customY) =>
    ipcRenderer.invoke("island:set-position", anchor, customX, customY),
  move_by: (dx, dy) => ipcRenderer.invoke("island:move-by", dx, dy),
  snap_current_position: () => ipcRenderer.invoke("island:snap-position"),
  pick_files_for_shelf: () => ipcRenderer.invoke("island:pick-files"),
  pick_folder_for_shortcut: () => ipcRenderer.invoke("island:pick-folder"),
  pick_cover_image: () => ipcRenderer.invoke("island:pick-cover-image"),
  pick_app_widget: () => ipcRenderer.invoke("island:pick-app"),
  list_installed_apps: () => ipcRenderer.invoke("island:list-installed-apps"),
  get_app_icon: (exePath) => ipcRenderer.invoke("island:get-app-icon", exePath),
  get_app_statuses: (names) => ipcRenderer.invoke("island:get-app-statuses", names),
  get_weather: (city) => ipcRenderer.invoke("island:get-weather", city),
  get_telemetry: () => ipcRenderer.invoke("island:get-telemetry"),
  get_now_playing: () => ipcRenderer.invoke("island:get-now-playing"),
  media_control: (action) => ipcRenderer.invoke("island:media-control", action),
  get_brightness: () => ipcRenderer.invoke("island:get-brightness"),
  set_brightness: (level) => ipcRenderer.invoke("island:set-brightness", level),
  get_clipboard: () => ipcRenderer.invoke("island:get-clipboard"),
  set_clipboard: (text) => ipcRenderer.invoke("island:set-clipboard", text),
  get_clipboard_rich: () => ipcRenderer.invoke("island:get-clipboard-rich"),
  set_clipboard_image: (filePath) => ipcRenderer.invoke("island:set-clipboard-image", filePath),
  start_file_drag: (filePath) => ipcRenderer.send("island:start-file-drag", filePath),
  get_displays: () => ipcRenderer.invoke("island:get-displays"),
  get_system_context: () => ipcRenderer.invoke("island:get-system-context"),
  open_recent_file: (queryHint) => ipcRenderer.invoke("island:open-recent-file", queryHint),
  move_window_display: (appHint, targetDisplay) =>
    ipcRenderer.invoke("island:move-window-display", appHint, targetDisplay),
  swap_monitors: () => ipcRenderer.invoke("island:swap-monitors"),
  snap_window: (appHint, side, targetDisplay) =>
    ipcRenderer.invoke("island:snap-window", appHint, side, targetDisplay),
  move_island_display: (targetDisplay) =>
    ipcRenderer.invoke("island:move-island-display", targetDisplay),
  play_playlist: (url, platform) => ipcRenderer.invoke("island:play-playlist", url, platform),
  mcp_call: (pregunta, opts) => ipcRenderer.invoke("island:mcp-call", pregunta, opts),
  mcp_list_tools: (opts) => ipcRenderer.invoke("island:mcp-list-tools", opts),
  close_active_window: () => ipcRenderer.invoke("island:close-active-window"),
  launch: (target) => ipcRenderer.invoke("island:launch", target),
  launch_and_paste: (target, promptText, appLabel) =>
    ipcRenderer.invoke("island:launch-and-paste", target, promptText, appLabel),
  play_media_query: (query, platform) =>
    ipcRenderer.invoke("island:play-media-query", query, platform),
  close_app: (name) => ipcRenderer.invoke("island:close-app", name),
  kb_load: () => ipcRenderer.invoke("island:kb-load"),
  kb_save: (data) => ipcRenderer.invoke("island:kb-save", data),
  system_action: (action) => ipcRenderer.invoke("island:system-action", action),
  nova_llm_route: (payload) => ipcRenderer.invoke("island:nova-llm-route", payload),
  open_project: (query) => ipcRenderer.invoke("island:open-project", query),
  find_projects: (query) => ipcRenderer.invoke("island:find-projects", query),
  list_recent_projects: () => ipcRenderer.invoke("island:list-recent-projects"),
  open_path_in_code: (folderPath) => ipcRenderer.invoke("island:open-path-in-code", folderPath),
  create_project: (name, locationHint, openInCode) =>
    ipcRenderer.invoke("island:create-project", name, locationHint, openInCode),
  open_project_terminal: (query) => ipcRenderer.invoke("island:open-project-terminal", query),
  project_git_status: (query) => ipcRenderer.invoke("island:project-git-status", query),
  voice_speak: (text, voice, geminiApiKey, ttsStyle) =>
    ipcRenderer.invoke("island:voice-speak", text, voice, geminiApiKey, ttsStyle),
  clone_jarvis_ref: (geminiVoice, geminiApiKey) =>
    ipcRenderer.invoke("island:clone-jarvis-ref", geminiVoice, geminiApiKey),
  get_disk_summary: () => ipcRenderer.invoke("island:get-disk-summary"),
  smart_home: (webhookUrl, action) => ipcRenderer.invoke("island:smart-home", webhookUrl, action),
  voice_set_listen: (enabled) => ipcRenderer.invoke("island:voice-set-listen", enabled),
  voice_mute_for: (seconds) => ipcRenderer.invoke("island:voice-mute-for", seconds),
  voice_set_engine: (useWhisper) => ipcRenderer.invoke("island:voice-set-engine", useWhisper),
  on_voice_event: (cb) => {
    const fn = (_e, msg) => cb(msg);
    ipcRenderer.on("island:voice-event", fn);
    return () => ipcRenderer.removeListener("island:voice-event", fn);
  },
  load_config: () => ipcRenderer.invoke("island:load-config"),
  save_config: (data) => ipcRenderer.invoke("island:save-config", data),
  get_auto_start: () => ipcRenderer.invoke("island:get-auto-start"),
  set_auto_start: (enabled) => ipcRenderer.invoke("island:set-auto-start", enabled),
  quick_control: (action) => ipcRenderer.invoke("island:quick-control", action),
  focus_app: (processHint) => ipcRenderer.invoke("island:focus-app", processHint),
  is_fullscreen: () => ipcRenderer.invoke("island:is-fullscreen"),
  get_file_path: (file) => {
    try {
      return webUtils.getPathForFile(file) || "";
    } catch {
      return "";
    }
  },
  glassdrop_start: (files) => ipcRenderer.invoke("island:glassdrop-start", files),
  glassdrop_rotate: () => ipcRenderer.invoke("island:glassdrop-rotate"),
  glassdrop_stop: () => ipcRenderer.invoke("island:glassdrop-stop"),
  glassmesh_list: () => ipcRenderer.invoke("island:glassmesh-list"),
  glassmesh_pair_request: (ip, port) => ipcRenderer.invoke("island:glassmesh-pair-request", ip, port),
  glassmesh_pair_confirm: (ip, port, challengeId, pin) =>
    ipcRenderer.invoke("island:glassmesh-pair-confirm", ip, port, challengeId, pin),
  glassmesh_remove: (peerId) => ipcRenderer.invoke("island:glassmesh-remove", peerId),
  glassmesh_send_file: (peerId, filePath) => ipcRenderer.invoke("island:glassmesh-send-file", peerId, filePath),
  glassmesh_send_clip: (peerId, text) => ipcRenderer.invoke("island:glassmesh-send-clip", peerId, text),
  claude_hook_status: () => ipcRenderer.invoke("island:claude-hook-status"),
  claude_hook_toggle: (enable) => ipcRenderer.invoke("island:claude-hook-toggle", enable),
  hub_tool: (toolName, args) => ipcRenderer.invoke("island:hub-tool", toolName, args),
  glassdrop_sync: (files) => ipcRenderer.invoke("island:glassdrop-sync", files),
  glassdeck_get_config: () => ipcRenderer.invoke("island:glassdeck-get-config"),
  glassdeck_save_config: (deckCfg) => ipcRenderer.invoke("island:glassdeck-save-config", deckCfg),
  prune_shelf_files: (files) => ipcRenderer.invoke("island:prune-shelf-files", files),
  glassdrop_open_folder: (subFolder) => ipcRenderer.invoke("island:glassdrop-open-folder", subFolder),
  on_glassdrop_event: (cb) => {
    const fn = (_e, msg) => cb(msg);
    ipcRenderer.on("island:glassdrop-event", fn);
    return () => ipcRenderer.removeListener("island:glassdrop-event", fn);
  },
  quit_app: () => ipcRenderer.invoke("island:quit"),
};

contextBridge.exposeInMainWorld("glassIsland", api);
