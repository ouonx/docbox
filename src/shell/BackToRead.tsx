// v0.7.1 转换 / 标注 / 编辑模式的右栏顶部提供“返回阅读”，回到阅读模式的右栏（查找 + 文档信息）。
// 未保存的标注 / 编辑由外壳的模式切换统一确认（App.confirmDiscardAnnotations）。
import { Icon } from "../icons/Icon";
import "../styles/doc-panel.css";

export function BackToRead({ onClick }: { onClick: () => void }) {
  return (
    <div className="back-to-read">
      <button className="button ghost small" onClick={onClick} title="回到阅读模式（查找、文档信息）"><Icon name="arrow_back" size={16} />返回阅读</button>
    </div>
  );
}
