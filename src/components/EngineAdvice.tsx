import type { EngineAdvice } from "../engines";

/** 检测不到或检测失败时的原因与下一步。 */
export function EngineAdviceList({ items }: { items: EngineAdvice[] }) {
  if (items.length === 0) return null;
  return (
    <div className="engine-advice">
      {items.map((item) => <div key={item.title} className={`engine-advice-item tone-${item.tone}`}><b>{item.title}</b><p>{item.text}</p>{item.detail ? <small title={item.detail}>{item.detail}</small> : null}</div>)}
    </div>
  );
}
