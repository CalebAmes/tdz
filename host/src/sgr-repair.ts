// A repair for what the serialize addon writes when a cell turns bold in the same step as dim is
// switched off.
//
// The addon lists the attribute changes as "1" (bold on) and then "22" (dim off) — but 22 means
// "normal intensity" and switches off bold as well, so the cell came out plain (seen with
// @xterm/addon-serialize 0.14: codex's bold prompt sign after a dim line). The fix is the order:
// reset the intensity first, then set bold.

const SGR = /\x1b\[([0-9;]+)m/g;

export function repairIntensity(data: string): string {
  return data.replace(SGR, (whole: string, list: string) => {
    if (!list.includes("22")) return whole;
    const params = list.split(";");
    let boldAt = -1;
    let normalAt = -1;
    for (let i = 0; i < params.length; i++) {
      const param = params[i];
      if (param === "38" || param === "48" || param === "58") {
        // A colour: its arguments (5;n or 2;r;g;b) are not attributes.
        i += params[i + 1] === "5" ? 2 : params[i + 1] === "2" ? 4 : 0;
      } else if (param === "1") {
        boldAt = i;
      } else if (param === "22" && boldAt >= 0) {
        normalAt = i;
      }
    }
    if (normalAt < 0) return whole;
    params.splice(normalAt, 1);
    params.splice(boldAt, 0, "22");
    return `\x1b[${params.join(";")}m`;
  });
}
