// 关于：版本、联系方式、许可证和手写签名。
import { useEffect, useRef } from "react";
import { BRAND } from "../brand";
import { LidBox } from "../box/LidBox";
import { reducedMotion } from "../paper/motion";
import { ABOUT_TEXT as T } from "../text/pages";
import { SIGN_SECONDS, SIGN_STROKES, SIGN_VIEWBOX } from "../text/signature";

const SPEED = 750; // 比原来的笔速稍快

function Signature() {
  const root = useRef<HTMLButtonElement>(null);
  function write() {
    if (!root.current) return;
    root.current.querySelectorAll<SVGPathElement>("mask path").forEach((path, index) => {
      path.getAnimations().forEach((animation) => animation.cancel());
      if (reducedMotion()) return;
      path.animate([{ strokeDashoffset: 1.12 }, { strokeDashoffset: 0 }], { duration: SIGN_STROKES[index].duration * SPEED, delay: SIGN_STROKES[index].delay * SPEED, easing: "ease-in-out", fill: "backwards" });
    });
    const studio = root.current.querySelector("span");
    studio?.getAnimations().forEach((animation) => animation.cancel());
    studio?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: reducedMotion() ? 150 : 300, delay: reducedMotion() ? 0 : SIGN_SECONDS * SPEED, fill: "backwards" });
  }
  useEffect(write, []);
  return (
    <button ref={root} className="signature" title={T.signTip} aria-label={T.signLabel} onClick={write}>
      <svg viewBox={SIGN_VIEWBOX} aria-hidden="true">
        {SIGN_STROKES.map((stroke, index) => (
          <g key={index} transform={`translate(${stroke.x} 0)`}>
            <mask id={`sign-${index}`} maskUnits="userSpaceOnUse" x="0" y="0" width="1000" height="1100"><path d={stroke.mask} pathLength="1" /></mask>
            <path className="ink" d={stroke.d} mask={`url(#sign-${index})`} />
          </g>
        ))}
      </svg>
      <span>{T.signStudio}</span>
    </button>
  );
}

const GITHUB = "M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12";

export function AboutPage({ onOpenUrl }: { onOpenUrl: (url: string) => void }) {
  return (
    <div className="about-page">
      <header>
        <LidBox />
        <div><h1>{BRAND.name}</h1><p>{BRAND.chineseName}</p></div>
        <span title={BRAND.buildId}>{T.version(BRAND.version)}</span>
      </header>
      <dl>
        <div><dt>{T.site}</dt><dd><button className="text-link" onClick={() => onOpenUrl(`https://${BRAND.website}`)}>{BRAND.website}</button></dd></div>
        <div><dt>{T.source}</dt><dd><button className="text-link" onClick={() => onOpenUrl(BRAND.repository)}><svg viewBox="0 0 24 24" aria-hidden="true"><path d={GITHUB} /></svg>GitHub</button></dd></div>
        <div><dt>{T.studio}</dt><dd><button className="text-link" onClick={() => onOpenUrl(`https://${BRAND.studio}`)}>{BRAND.studio}</button></dd></div>
        <div><dt>{T.contact}</dt><dd><button className="text-link" onClick={() => onOpenUrl(`mailto:${BRAND.email}`)}>{BRAND.email}</button></dd></div>
      </dl>
      <h2>{T.license}</h2>
      {T.licenseText.map((line) => <p key={line}>{line}</p>)}
      <h2>{T.parts}</h2>
      <p>{T.partsText}</p>
      <footer><Signature /><small>{BRAND.copyright}</small></footer>
    </div>
  );
}
