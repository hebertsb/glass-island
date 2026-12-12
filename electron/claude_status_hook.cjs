#!/usr/bin/env node
// Hook oficial statusLine para Claude Code -> guarda métricas reales en ~/.claude/glassdeck_usage.json
// Configuración en ~/.claude/settings.json:
//   "statusLine": { "type": "command", "command": "node \"<ruta>/electron/claude_status_hook.cjs\"" }
const fs = require("fs");
const os = require("os");
const path = require("path");

let raw = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  if (raw.length < 256 * 1024) raw += chunk;
});
process.stdin.on("end", () => {
  try {
    const data = JSON.parse(raw || "{}");
    const outDir = path.join(os.homedir(), ".claude");
    fs.mkdirSync(outDir, { recursive: true });
    const payload = {
      updatedAt: Date.now(),
      model: data?.model?.display_name || data?.model?.id || "",
      workspace: data?.workspace?.current_dir || data?.cwd || "",
      costUsd: typeof data?.cost?.total_cost_usd === "number" ? data.cost.total_cost_usd : null,
      contextPct:
        typeof data?.context_window?.used_percentage === "number"
          ? Math.round(data.context_window.used_percentage)
          : null,
      fiveHourPct:
        typeof data?.rate_limits?.five_hour?.used_percentage === "number"
          ? Math.round(data.rate_limits.five_hour.used_percentage)
          : null,
      fiveHourResetAt: data?.rate_limits?.five_hour?.resets_at || null,
      sevenDayPct:
        typeof data?.rate_limits?.seven_day?.used_percentage === "number"
          ? Math.round(data.rate_limits.seven_day.used_percentage)
          : null,
      sevenDayResetAt: data?.rate_limits?.seven_day?.resets_at || null,
    };
    const dest = path.join(outDir, "glassdeck_usage.json");
    const tmp = `${dest}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), "utf8");
    fs.renameSync(tmp, dest);

    const parts = [];
    if (payload.model) parts.push(payload.model);
    if (payload.fiveHourPct != null) parts.push(`5h: ${payload.fiveHourPct}%`);
    if (payload.contextPct != null) parts.push(`ctx: ${payload.contextPct}%`);
    if (payload.costUsd != null) parts.push(`$${payload.costUsd.toFixed(2)}`);
    process.stdout.write(parts.join(" | ") || "Claude Code");
  } catch {
    process.stdout.write("Claude Code");
  }
});
