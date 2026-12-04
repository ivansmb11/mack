const WEEKDAYS = ["domingo", "lunes", "martes", "miércoles", "jueves", "viernes", "sábado"];

export type Cadence = "daily" | "weekdays" | "weekly" | "hourly" | "custom";
export const CADENCES: Record<Cadence, string> = {
  daily: "Todos los días",
  weekdays: "Días hábiles",
  weekly: "Cada lunes",
  hourly: "Cada hora",
  custom: "Cron personalizado",
};

export function toCron(cadence: Cadence, time: string, custom: string): string {
  const [h, m] = time.split(":").map(Number);
  return {
    daily: `${m} ${h} * * *`,
    weekdays: `${m} ${h} * * 1-5`,
    weekly: `${m} ${h} * * 1`,
    hourly: "0 * * * *",
    custom: custom.trim(),
  }[cadence];
}

/** Reads back the cron shapes this panel writes; anything else is shown as the raw expression. */
export function describeSchedule(expr: string): string {
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5) return expr;
  const [m, h, dom, mon, dow] = parts;
  if (m === "0" && h === "*" && dom === "*" && mon === "*" && dow === "*") return "Cada hora";
  if (!/^\d+$/.test(m) || !/^\d+$/.test(h) || dom !== "*" || mon !== "*") return expr;
  const at = `a las ${h}:${m.padStart(2, "0")}`;
  if (dow === "*") return `Todos los días ${at}`;
  if (dow === "1-5") return `Días hábiles ${at}`;
  if (/^[0-6]$/.test(dow)) return `Cada ${WEEKDAYS[Number(dow)]} ${at}`;
  return expr;
}
