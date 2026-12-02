/**
 * Shared Sakura Pixel-Art SVG primitives used by both the `.me` RPG Status Card
 * and the Group Welcome / Member Left cards so all visual cards share one cohesive aesthetic.
 */

export function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function truncateText(value: string, maxLen: number): string {
  const clean = value.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(1, maxLen - 3)).trimEnd()}...`;
}

/**
 * Generates an SVG polygon path for an 8-bit pixel-stepped header bar
 * (pixel-stepped top corners, flat bottom edge flush against the header divider).
 */
export function pixelTopHeaderPath(
  x: number,
  y: number,
  w: number,
  h: number,
  step = 4,
): string {
  const s = step;
  const s2 = step * 2;
  return [
    `M ${x + s2} ${y}`,
    `H ${x + w - s2}`,
    `V ${y + s}`,
    `H ${x + w - s}`,
    `V ${y + s2}`,
    `H ${x + w}`,
    `V ${y + h}`,
    `H ${x}`,
    `V ${y + s2}`,
    `H ${x + s}`,
    `V ${y + s}`,
    `H ${x + s2}`,
    "Z",
  ].join(" ");
}

/**
 * Generates an SVG polygon path for an 8-bit pixel-stepped chamfered rectangle
 * (authentic stair-step pixel corners instead of smooth Bezier radii).
 */
export function pixelSteppedRectPath(
  x: number,
  y: number,
  w: number,
  h: number,
  step = 4,
): string {
  const s = step;
  const s2 = step * 2;
  return [
    `M ${x + s2} ${y}`,
    `H ${x + w - s2}`,
    `V ${y + s}`,
    `H ${x + w - s}`,
    `V ${y + s2}`,
    `H ${x + w}`,
    `V ${y + h - s2}`,
    `H ${x + w - s}`,
    `V ${y + h - s}`,
    `H ${x + w - s2}`,
    `V ${y + h}`,
    `H ${x + s2}`,
    `V ${y + h - s}`,
    `H ${x + s}`,
    `V ${y + h - s2}`,
    `H ${x}`,
    `V ${y + s2}`,
    `H ${x + s}`,
    `V ${y + s}`,
    `H ${x + s2}`,
    "Z",
  ].join(" ");
}

/**
 * Renders a crisp pixel-stepped RPG window card with optional drop shadow,
 * maroon pixel outline, and inner bevel highlight.
 */
export function pixelCardFrame(
  x: number,
  y: number,
  w: number,
  h: number,
  options?: {
    fill?: string;
    stroke?: string;
    innerStroke?: string;
    shadowColor?: string;
    step?: number;
    strokeWidth?: number;
  },
): string {
  const fill = options?.fill ?? "#fff6fa";
  const stroke = options?.stroke ?? "#581739";
  const innerStroke = options?.innerStroke ?? "#f5bcd6";
  const shadowColor = options?.shadowColor ?? "#d982ad";
  const step = options?.step ?? 4;
  const sw = options?.strokeWidth ?? 3;
  const outerPath = pixelSteppedRectPath(x, y, w, h, step);
  const shadowPath = pixelSteppedRectPath(x + 4, y + 5, w, h, step);
  const innerPath = pixelSteppedRectPath(x + 4, y + 4, w - 8, h - 8, Math.max(2, step - 1));
  return `
    <g>
      <path d="${shadowPath}" fill="${shadowColor}" opacity="0.42"/>
      <path d="${outerPath}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="miter"/>
      <path d="${innerPath}" fill="none" stroke="${innerStroke}" stroke-width="1.6"/>
    </g>`;
}

/**
 * Crisp 4-point pixel sparkle star.
 */
export function pixelSparkle(
  cx: number,
  cy: number,
  size = 10,
  fill = "#ffffff",
  stroke?: string,
): string {
  const s = size;
  const u = Math.max(2, Math.round(s * 0.28));
  const strokeAttr = stroke ? `stroke="${stroke}" stroke-width="1.8" stroke-linejoin="miter"` : "";
  return `
    <path d="M ${cx} ${cy - s} L ${cx + u} ${cy - u} L ${cx + s} ${cy} L ${cx + u} ${cy + u} L ${cx} ${cy + s} L ${cx - u} ${cy + u} L ${cx - s} ${cy} L ${cx - u} ${cy - u} Z"
      fill="${fill}" ${strokeAttr}/>`;
}

/**
 * Cute 5-petal pixel-styled Sakura blossom with dark plum outline, soft pink petals,
 * inner white highlight, and warm center stamens.
 */
export function pixelSakuraBlossom(cx: number, cy: number, scale = 1, rotateDeg = 0): string {
  const petals = [0, 72, 144, 216, 288]
    .map(
      (deg) => `
      <g transform="rotate(${deg})">
        <path d="M -5 -4 C -11 -10, -10 -22, -3 -24 L 0 -20 L 3 -24 C 10 -22, 11 -10, 5 -4 Z"
          fill="#ff9ec8" stroke="#581739" stroke-width="2.4" stroke-linejoin="round"/>
        <path d="M -3.2 -6 C -6.8 -10.5, -6.2 -17.5, -1.5 -19.5 L 0 -16.8 L 1.5 -19.5 C 6.2 -17.5, 6.8 -10.5, 3.2 -6 Z"
          fill="#ffd6e9"/>
        <path d="M -1.5 -8 C -3 -11, -2.5 -14.5, 0 -15.5 C 2.5 -14.5, 3 -11, 1.5 -8 Z"
          fill="#fff5fa"/>
      </g>`,
    )
    .join("");

  return `
    <g transform="translate(${cx}, ${cy}) rotate(${rotateDeg}) scale(${scale})">
      ${petals}
      <circle cx="0" cy="0" r="4.8" fill="#f43f8e" stroke="#581739" stroke-width="1.8"/>
      <circle cx="0" cy="0" r="2.2" fill="#fde047"/>
      <circle cx="-3.8" cy="-3.2" r="1.1" fill="#fff5fa"/>
      <circle cx="3.8" cy="-2.6" r="1.1" fill="#fff5fa"/>
      <circle cx="0.6" cy="4.2" r="1.1" fill="#fff5fa"/>
    </g>`;
}

/**
 * Closed sakura flower bud with dark plum calyx.
 */
export function pixelSakuraBud(cx: number, cy: number, scale = 1, rotateDeg = 0): string {
  return `
    <g transform="translate(${cx}, ${cy}) rotate(${rotateDeg}) scale(${scale})">
      <path d="M 0 -13 C 8 -10, 9 2, 0 8 C -9 2, -8 -10, 0 -13 Z" fill="#ff9cc8" stroke="#581739" stroke-width="2.4"/>
      <path d="M -1 -10 C 3 -8, 4 -1, 0 4 C -3 -1, -3 -8, -1 -10 Z" fill="#ffe1ef"/>
      <path d="M -6 3 Q 0 11 6 3 L 4 10 L -4 10 Z" fill="#7d254d" stroke="#581739" stroke-width="1.8" stroke-linejoin="round"/>
    </g>`;
}

/**
 * Floating drifting sakura petal with crisp maroon pixel-art outline.
 */
export function pixelFloatingPetal(x: number, y: number, rotateDeg = 0, scale = 1): string {
  return `
    <g transform="translate(${x}, ${y}) rotate(${rotateDeg}) scale(${scale})">
      <path d="M 0 -12 C 9 -8, 12 4, 2 12 L 0 8 L -2 12 C -12 4, -9 -8, 0 -12 Z"
        fill="#ff9ec8" stroke="#581739" stroke-width="2.4" stroke-linejoin="round"/>
      <path d="M 0 -8 C 5 -5, 6 2, 0 7 C -5 2, -5 -5, 0 -8 Z" fill="#ffd9eb"/>
      <circle cx="-1" cy="-3" r="1.8" fill="#ffffff" opacity="0.85"/>
    </g>`;
}

/**
 * Overhanging top-left pixel-art sakura branch cluster.
 */
export function sakuraBranchTopLeft(scale = 1): string {
  return `
    <g transform="scale(${scale})">
      <!-- Stepped dark plum branch -->
      <path d="M -10 124 L 38 96 L 86 72 L 154 50 L 214 38 L 222 46 L 158 62 L 94 86 L 46 112 L -10 144 Z"
        fill="#6e2445" stroke="#42112b" stroke-width="3" stroke-linejoin="round"/>
      <path d="M 52 88 L 96 26 L 138 -6 L 150 2 L 108 36 L 64 94 Z"
        fill="#6e2445" stroke="#42112b" stroke-width="2.6" stroke-linejoin="round"/>
      <path d="M 102 78 L 144 104 L 166 112 L 160 120 L 136 110 L 92 86 Z"
        fill="#6e2445" stroke="#42112b" stroke-width="2.4" stroke-linejoin="round"/>
      <!-- Warm wood highlights -->
      <path d="M 6 124 L 84 80 L 154 56" fill="none" stroke="#a64b74" stroke-width="3" stroke-linecap="round"/>
      <path d="M 62 84 L 102 30" fill="none" stroke="#a64b74" stroke-width="2.5" stroke-linecap="round"/>
      <!-- Blossoms & buds -->
      ${pixelSakuraBud(196, 34, 0.72, 52)}
      ${pixelSakuraBud(156, 108, 0.76, 128)}
      ${pixelSakuraBud(22, 68, 0.68, -28)}
      ${pixelSakuraBlossom(152, 46, 0.78, 18)}
      ${pixelSakuraBlossom(104, 78, 0.94, -12)}
      ${pixelSakuraBlossom(52, 42, 1.06, 10)}
      ${pixelSakuraBlossom(24, 112, 0.72, 34)}
      ${pixelSakuraBlossom(118, 14, 0.76, -24)}
    </g>`;
}

/**
 * Overhanging bottom-right pixel-art sakura branch cluster.
 */
export function sakuraBranchBottomRight(canvasW: number, canvasH: number, scale = 1): string {
  return `
    <g transform="translate(${canvasW}, ${canvasH}) scale(${scale})">
      <!-- Stepped dark plum branch reaching in from bottom-right -->
      <path d="M 12 -46 L -48 -78 L -116 -108 L -178 -134 L -186 -124 L -124 -94 L -58 -62 L 12 -24 Z"
        fill="#6e2445" stroke="#42112b" stroke-width="3" stroke-linejoin="round"/>
      <path d="M -78 -86 L -48 -144 L -26 -172 L -16 -166 L -38 -136 L -66 -80 Z"
        fill="#6e2445" stroke="#42112b" stroke-width="2.6" stroke-linejoin="round"/>
      <path d="M -108 -96 L -156 -80 L -182 -68 L -178 -58 L -148 -70 L -102 -86 Z"
        fill="#6e2445" stroke="#42112b" stroke-width="2.4" stroke-linejoin="round"/>
      <path d="M -12 -42 L -112 -98 L -172 -124" fill="none" stroke="#a64b74" stroke-width="3" stroke-linecap="round"/>
      <!-- Blossoms & buds -->
      ${pixelSakuraBud(-176, -126, 0.78, -58)}
      ${pixelSakuraBud(-170, -64, 0.72, -108)}
      ${pixelSakuraBud(-24, -162, 0.74, 14)}
      ${pixelSakuraBlossom(-118, -94, 1.0, -16)}
      ${pixelSakuraBlossom(-62, -112, 0.82, 22)}
      ${pixelSakuraBlossom(-54, -44, 0.92, 8)}
      ${pixelSakuraBlossom(-148, -114, 0.68, 30)}
    </g>`;
}

/**
 * Rolling layered pastel-pink pixel-stepped clouds along the bottom edge of a card.
 */
export function pixelBottomClouds(width: number, height: number): string {
  const y = height;
  // Back soft pink cloud skyline (pixel-stepped path)
  const backSteps = [
    `M 0 ${y}`,
    `V ${y - 62}`,
    `H 36 V ${y - 78} H 76 V ${y - 90} H 124 V ${y - 78} H 164 V ${y - 58} H 212`,
    `V ${y - 72} H 264 V ${y - 54} H 320 V ${y - 42} H 396`,
    `V ${y - 54} H 458 V ${y - 68} H 526 V ${y - 56} H 584 V ${y - 40} H 662`,
    `V ${y - 58} H 724 V ${y - 74} H 794 V ${y - 58} H 856 V ${y - 78} H 928 V ${y - 92} H 988 V ${y - 74} H ${width}`,
    `V ${y} Z`,
  ].join(" ");

  // Front luminous cream-pink pixel cloud bank
  const frontSteps = [
    `M 0 ${y}`,
    `V ${y - 38}`,
    `H 52 V ${y - 52} H 116 V ${y - 62} H 176 V ${y - 48} H 244`,
    `V ${y - 34} H 328 V ${y - 46} H 408 V ${y - 32} H 512`,
    `V ${y - 48} H 596 V ${y - 36} H 694 V ${y - 52} H 776 V ${y - 40} H 856`,
    `V ${y - 58} H 938 V ${y - 46} H ${width}`,
    `V ${y} Z`,
  ].join(" ");

  return `
    <g shape-rendering="crispEdges">
      <path d="${backSteps}" fill="#ffd2e7" opacity="0.72"/>
      <path d="${frontSteps}" fill="#ffe9f4" stroke="#ffffff" stroke-width="3"/>
    </g>`;
}

/**
 * Soft pixel-stepped sky cloud accent (top-right corner).
 */
export function pixelSkyCloud(x: number, y: number, opacity = 0.52): string {
  const path = [
    `M ${x} ${y + 28}`,
    `H ${x + 28} V ${y + 18} H ${x + 68} V ${y + 6} H ${x + 124} V ${y - 4} H ${x + 178} V ${y + 12} H ${x + 220}`,
    `V ${y + 28} Z`,
  ].join(" ");
  return `<path d="${path}" fill="#ffeaf4" opacity="${opacity}" shape-rendering="crispEdges"/>`;
}

/**
 * Subtle rose-plum pixel castle/town silhouette for the `.me` left sidebar footer.
 */
export function pixelSidebarCastle(x: number, bottomY: number): string {
  const p = [
    `M ${x} ${bottomY}`,
    `V ${bottomY - 42}`,
    `H ${x + 14} V ${bottomY - 64} H ${x + 22} V ${bottomY - 78} H ${x + 28} V ${bottomY - 64} H ${x + 36} V ${bottomY - 46}`,
    `H ${x + 56} V ${bottomY - 58} H ${x + 64} V ${bottomY - 52} H ${x + 72} V ${bottomY - 58} H ${x + 80} V ${bottomY - 44}`,
    `H ${x + 96} V ${bottomY - 82} H ${x + 104} V ${bottomY - 96} H ${x + 112} V ${bottomY - 82} H ${x + 122} V ${bottomY - 50}`,
    `H ${x + 142} V ${bottomY - 66} H ${x + 158} V ${bottomY - 46} H ${x + 184} V ${bottomY - 34} H ${x + 198}`,
    `V ${bottomY} Z`,
  ].join(" ");
  return `
    <g shape-rendering="crispEdges">
      <path d="${p}" fill="#b34d7c" opacity="0.58"/>
      <rect x="${x + 103}" y="${bottomY - 72}" width="6" height="10" fill="#ffd8eb" opacity="0.65"/>
      <rect x="${x + 22}" y="${bottomY - 54}" width="5" height="8" fill="#ffd8eb" opacity="0.55"/>
      <rect x="${x + 147}" y="${bottomY - 54}" width="5" height="8" fill="#ffd8eb" opacity="0.55"/>
    </g>`;
}

/**
 * Multi-layered retro Sakura display headline (`Welcome!` / `Member Left`)
 * with 3D plum pixel drop shadow, bold maroon outline, and luminous white-to-rose fill.
 */
export function sakuraDisplayTitle(
  text: string,
  x: number,
  y: number,
  fontSize: number,
  anchor: "middle" | "start" = "middle",
  gradId = "sakuraTitleGrad",
): string {
  const safe = escapeXml(text);
  const fontAttr = `font-family="Segoe UI, Trebuchet MS, Arial Black, sans-serif" font-size="${fontSize}" font-weight="900" letter-spacing="1.5" text-anchor="${anchor}"`;
  return `
    <g>
      <!-- Deep 3D pixel drop base -->
      <text x="${x}" y="${y + 7}" ${fontAttr} fill="#581739" stroke="#581739" stroke-width="14" stroke-linejoin="round">${safe}</text>
      <!-- Mid rose extrusion -->
      <text x="${x}" y="${y + 3}" ${fontAttr} fill="#b52d68" stroke="#581739" stroke-width="13" stroke-linejoin="round">${safe}</text>
      <!-- Crisp outer outline + gradient fill -->
      <text x="${x}" y="${y}" ${fontAttr} fill="url(#${gradId})" stroke="#581739" stroke-width="11" paint-order="stroke fill" stroke-linejoin="round">${safe}</text>
    </g>`;
}
