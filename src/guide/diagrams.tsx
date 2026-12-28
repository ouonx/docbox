// 教程示意图：纯 SVG 简化界面，颜色全部来自 guide.css 里的 gd-* 类（使用 --db-* 变量），深浅主题通用。
import type { ReactNode } from "react";

function Svg({ label, children }: { label: string; children: ReactNode }) {
  return <svg className="gd-svg" viewBox="0 0 400 220" role="img" aria-label={label} preserveAspectRatio="xMidYMid meet">{children}</svg>;
}

/** 一页纸上的若干行“文字” */
function Lines({ x, y, w, n, gap = 9, h = 4, last = 0.6 }: { x: number; y: number; w: number; n: number; gap?: number; h?: number; last?: number }) {
  return <>{Array.from({ length: n }, (_, i) => <rect key={i} className="gd-tl" x={x} y={y + i * gap} width={i === n - 1 ? w * last : w} height={h} rx={2} />)}</>;
}

function Window({ children }: { children: ReactNode }) {
  return (
    <>
      <rect className="gd-win" x={6} y={6} width={388} height={208} rx={8} />
      <path className="gd-ln" d="M6 34H394" />
      <circle className="gd-dot" cx={20} cy={20} r={3} /><circle className="gd-dot" cx={31} cy={20} r={3} /><circle className="gd-dot" cx={42} cy={20} r={3} />
      {children}
    </>
  );
}

/** 顶部模式按钮：阅读 / 页面 / 编辑 / 转换 */
function Modes({ active }: { active: number }) {
  const names = ["阅读", "页面", "编辑", "转换"];
  return <>{names.map((n, i) => (
    <g key={n}>
      <rect className={i === active ? "gd-pill on" : "gd-pill"} x={118 + i * 40} y={11} width={36} height={16} rx={8} />
      <text className={i === active ? "gd-t on" : "gd-t"} x={136 + i * 40} y={23} textAnchor="middle">{n}</text>
    </g>
  ))}</>;
}

function Arrow({ d }: { d: string }) { return <path className="gd-arrow" d={d} />; }

export function StartDiagram() {
  return (
    <Svg label="首页示意：选择工具、添加文件、选择保存位置并开始">
      <Window>
        <rect className="gd-side" x={7} y={35} width={62} height={178} />
        {[0, 1, 2, 3].map((i) => <rect key={i} className={i === 0 ? "gd-nav on" : "gd-nav"} x={14} y={44 + i * 18} width={48} height={11} rx={4} />)}
        {[0, 1, 2, 3, 4, 5].map((i) => {
          const x = 84 + (i % 3) * 76, y = 46 + Math.floor(i / 3) * 44;
          return <g key={i}><rect className={i === 1 ? "gd-card on" : "gd-card"} x={x} y={y} width={68} height={36} rx={6} /><rect className="gd-ico" x={x + 7} y={y + 7} width={12} height={12} rx={3} /><rect className="gd-tl" x={x + 7} y={y + 25} width={40} height={4} rx={2} /></g>;
        })}
        <circle className="gd-step" cx={152} cy={46} r={8} /><text className="gd-t on" x={152} y={50} textAnchor="middle">1</text>
        <rect className="gd-drop" x={84} y={138} width={224} height={38} rx={6} />
        <text className="gd-t" x={196} y={161} textAnchor="middle">拖入文件或文件夹</text>
        <circle className="gd-step" cx={90} cy={138} r={8} /><text className="gd-t on" x={90} y={142} textAnchor="middle">2</text>
        <rect className="gd-field" x={84} y={188} width={150} height={16} rx={4} />
        <text className="gd-t" x={92} y={199}>保存位置</text>
        <rect className="gd-btn" x={246} y={188} width={62} height={16} rx={4} /><text className="gd-t on" x={277} y={199} textAnchor="middle">开始</text>
        <circle className="gd-step" cx={238} cy={188} r={8} /><text className="gd-t on" x={238} y={192} textAnchor="middle">3</text>
        <rect className="gd-card" x={322} y={46} width={64} height={130} rx={6} />
        <text className="gd-t" x={354} y={64} textAnchor="middle">历史记录</text>
        <Lines x={330} y={74} w={48} n={6} gap={14} h={6} last={0.7} />
      </Window>
    </Svg>
  );
}

export function ReadDiagram() {
  return (
    <Svg label="阅读界面示意：缩略图、页面、搜索框与命中高亮">
      <Window><Modes active={0} />
        <rect className="gd-side" x={7} y={35} width={60} height={178} />
        {[0, 1, 2].map((i) => <g key={i}><rect className={i === 0 ? "gd-paper sel" : "gd-paper"} x={16} y={44 + i * 54} width={42} height={48} rx={2} /><Lines x={21} y={52 + i * 54} w={32} n={4} gap={8} h={3} /></g>)}
        <rect className="gd-canvas" x={68} y={35} width={325} height={178} />
        <rect className="gd-paper" x={110} y={44} width={190} height={170} rx={2} />
        <rect className="gd-tl" x={126} y={58} width={90} height={7} rx={2} />
        <Lines x={126} y={76} w={156} n={4} gap={11} h={4} last={0.9} />
        <rect className="gd-hit" x={126} y={118} width={44} height={9} rx={2} />
        <Lines x={126} y={120} w={156} n={1} h={4} />
        <Lines x={126} y={140} w={156} n={4} gap={11} h={4} last={0.5} />
        <rect className="gd-pop" x={252} y={42} width={136} height={22} rx={6} />
        <circle className="gd-ring" cx={264} cy={53} r={4} /><path className="gd-ring" d="M267 56l4 4" />
        <text className="gd-t" x={278} y={57}>1 / 3</text>
        <text className="gd-t on" x={354} y={57}>Ctrl F</text>
      </Window>
    </Svg>
  );
}

export function ViewDiagram() {
  return (
    <Svg label="平移与缩放示意：抓手拖动页面，Ctrl 加滚轮缩放">
      <Window><Modes active={0} />
        <rect className="gd-canvas" x={7} y={35} width={386} height={178} />
        <rect className="gd-paper" x={70} y={48} width={150} height={170} rx={2} />
        <rect className="gd-tl" x={86} y={62} width={70} height={7} rx={2} />
        <Lines x={86} y={80} w={118} n={8} gap={11} />
        <circle className="gd-focus" cx={150} cy={118} r={26} />
        <path className="gd-ring" d="M150 104v28M136 118h28" />
        <path className="gd-hand" d="M290 148v-22a5 5 0 0110 0v8m0-4a5 5 0 0110 0v4m0-2a5 5 0 0110 0v20c0 10-8 16-17 16h-4c-8 0-12-4-16-9l-8-12a5 5 0 018-6l5 5" />
        <Arrow d="M250 100h74M317 94l7 6-7 6" />
        <rect className="gd-pop" x={296} y={42} width={90} height={22} rx={6} />
        <text className="gd-t" x={341} y={57} textAnchor="middle">Ctrl + 滚轮</text>
        <rect className="gd-pop" x={14} y={186} width={50} height={20} rx={6} />
        <text className="gd-t" x={39} y={200} textAnchor="middle">100%</text>
        <text className="gd-t on" x={274} y={90}>H / 空格</text>
      </Window>
    </Svg>
  );
}

export function PagesDiagram() {
  return (
    <Svg label="页面整理示意：缩略图网格中拖动排序">
      <Window><Modes active={1} />
        <rect className="gd-canvas" x={7} y={35} width={386} height={178} />
        {Array.from({ length: 8 }, (_, i) => {
          const x = 24 + (i % 4) * 90, y = 46 + Math.floor(i / 4) * 84;
          const dragged = i === 2;
          return <g key={i} opacity={dragged ? 0.35 : 1}><rect className={dragged ? "gd-paper sel" : "gd-paper"} x={x} y={y} width={56} height={64} rx={2} /><Lines x={x + 7} y={y + 9} w={42} n={5} gap={9} h={3} /><text className="gd-t" x={x + 28} y={y + 77} textAnchor="middle">{i + 1}</text></g>;
        })}
        <g transform="translate(246 112) rotate(-5)"><rect className="gd-paper sel" x={0} y={0} width={56} height={64} rx={2} /><Lines x={7} y={9} w={42} n={5} gap={9} h={3} /></g>
        <Arrow d="M214 84C230 110 236 120 244 134" />
        <rect className="gd-pop" x={236} y={42} width={150} height={20} rx={6} />
        <text className="gd-t" x={311} y={56} textAnchor="middle">旋转 · 删除 · 复制 · 插空白页</text>
      </Window>
    </Svg>
  );
}

export function EditDiagram() {
  return (
    <Svg label="编辑·改内容示意：点选文字行，格式栏调整字体字号颜色">
      <Window><Modes active={2} />
        <rect className="gd-side" x={7} y={35} width={386} height={22} />
        <text className="gd-t on" x={16} y={50}>改内容</text><text className="gd-t" x={62} y={50}>标注</text>
        {["T", "图", "□", "○"].map((s, i) => <g key={s}><rect className="gd-ico" x={104 + i * 24} y={39} width={18} height={14} rx={3} /><text className="gd-t" x={113 + i * 24} y={50} textAnchor="middle">{s}</text></g>)}
        <text className="gd-t" x={338} y={50}>撤销 重做</text>
        <rect className="gd-canvas" x={7} y={57} width={386} height={156} />
        <rect className="gd-paper" x={90} y={66} width={220} height={150} rx={2} />
        <rect className="gd-tl" x={108} y={82} width={100} height={7} rx={2} />
        <rect className="gd-sel" x={104} y={134} width={150} height={14} rx={2} />
        <Lines x={108} y={138} w={142} n={1} h={5} />
        {[[104, 134], [254, 134], [104, 148], [254, 148]].map(([x, y]) => <rect key={`${x}${y}`} className="gd-handle" x={x - 2.5} y={y - 2.5} width={5} height={5} />)}
        <Lines x={108} y={100} w={180} n={2} gap={12} h={4} last={0.95} />
        <Lines x={108} y={162} w={180} n={4} gap={12} h={4} last={0.5} />
        <rect className="gd-pop" x={104} y={104} width={196} height={22} rx={6} />
        <text className="gd-t" x={114} y={118}>微软雅黑 ▾  14   A   B  I  U  S</text>
      </Window>
    </Svg>
  );
}

export function AnnotDiagram() {
  return (
    <Svg label="编辑·标注示意：高亮、下划线、便签、箭头与签名">
      <Window><Modes active={2} />
        <rect className="gd-side" x={7} y={35} width={386} height={22} />
        <text className="gd-t" x={16} y={50}>改内容</text><text className="gd-t on" x={62} y={50}>标注</text>
        <rect className="gd-ico" x={104} y={39} width={18} height={14} rx={3} /><rect className="gd-hit" x={107} y={43} width={12} height={6} />
        <rect className="gd-ico" x={128} y={39} width={18} height={14} rx={3} /><path className="gd-ring" d="M132 49h10" />
        <rect className="gd-ico" x={152} y={39} width={18} height={14} rx={3} /><path className="gd-ring" d="M156 46h10" />
        <rect className="gd-ico" x={176} y={39} width={18} height={14} rx={3} /><path className="gd-ring" d="M180 50l10-8" />
        <rect className="gd-ico" x={200} y={39} width={18} height={14} rx={3} /><path className="gd-ring" d="M204 49c3-8 6 6 10-2" />
        <rect className="gd-canvas" x={7} y={57} width={386} height={156} />
        <rect className="gd-paper" x={90} y={66} width={220} height={150} rx={2} />
        <rect className="gd-tl" x={108} y={80} width={100} height={7} rx={2} />
        <rect className="gd-hit" x={108} y={96} width={92} height={9} rx={2} /><Lines x={108} y={98} w={170} n={1} h={4} />
        <Lines x={108} y={112} w={170} n={1} h={4} /><path className="gd-under" d="M108 120h110" />
        <Lines x={108} y={130} w={170} n={3} gap={11} h={4} last={0.5} />
        <rect className="gd-sticky" x={286} y={88} width={22} height={22} rx={3} />
        <path className="gd-sign" d="M112 192c8-16 12 6 20-4s8 8 18-2 10 6 22-4" />
        <rect className="gd-pop" x={318} y={150} width={68} height={24} rx={6} />
        <text className="gd-t" x={352} y={166} textAnchor="middle">签名库</text>
      </Window>
    </Svg>
  );
}

export function ConvertDiagram() {
  return (
    <Svg label="转换为 PDF 示意：Office 文件借用本机 Office 或 WPS 转成 PDF">
      <rect className="gd-win" x={6} y={6} width={388} height={208} rx={8} />
      {["DOCX", "XLSX", "PPTX"].map((n, i) => <g key={n}><rect className="gd-paper" x={24} y={22 + i * 50} width={46} height={42} rx={3} /><rect className="gd-ico" x={30} y={28 + i * 50} width={34} height={12} rx={3} /><text className="gd-t on" x={47} y={38 + i * 50} textAnchor="middle">{n}</text><Lines x={30} y={46 + i * 50} w={30} n={2} gap={7} h={3} /></g>)}
      <Arrow d="M82 86h46M122 80l7 6-7 6" />
      <rect className="gd-card on" x={138} y={52} width={124} height={72} rx={8} />
      <text className="gd-t" x={200} y={72} textAnchor="middle">本机转换引擎</text>
      {["Office", "WPS", "内置"].map((n, i) => <g key={n}><rect className={i === 0 ? "gd-pill on" : "gd-pill"} x={148 + i * 36} y={82} width={32} height={16} rx={8} /><text className={i === 0 ? "gd-t on" : "gd-t"} x={164 + i * 36} y={94} textAnchor="middle">{n}</text></g>)}
      <text className="gd-t" x={200} y={116} textAnchor="middle">按顺序用第一个可用的</text>
      <Arrow d="M272 86h46M312 80l7 6-7 6" />
      <rect className="gd-paper" x={330} y={58} width={50} height={58} rx={3} />
      <rect className="gd-btn" x={337} y={65} width={36} height={14} rx={3} /><text className="gd-t on" x={355} y={76} textAnchor="middle">PDF</text>
      <Lines x={338} y={88} w={34} n={3} gap={8} h={3} />
      <rect className="gd-drop" x={24} y={176} width={352} height={28} rx={6} />
      <text className="gd-t" x={200} y={194} textAnchor="middle">文本、Markdown、HTML、图片已内置，不需要 Office</text>
    </Svg>
  );
}

export function ExportDiagram() {
  return (
    <Svg label="PDF 导出与 OCR 示意：PDF 导出为多种格式，扫描件识别后可搜索">
      <rect className="gd-win" x={6} y={6} width={388} height={208} rx={8} />
      <rect className="gd-paper" x={22} y={20} width={44} height={56} rx={3} /><Lines x={29} y={28} w={30} n={5} gap={9} h={3} />
      <text className="gd-t" x={44} y={92} textAnchor="middle">电子 PDF</text>
      <Arrow d="M76 48h40M110 42l7 6-7 6" />
      {["Word", "Excel", "PPT", "图片", "文本"].map((n, i) => <g key={n}><rect className="gd-card" x={128 + (i % 3) * 84} y={22 + Math.floor(i / 3) * 34} width={76} height={26} rx={6} /><text className="gd-t" x={166 + (i % 3) * 84} y={39 + Math.floor(i / 3) * 34} textAnchor="middle">{n}</text></g>)}
      <path className="gd-ln" d="M16 108H384" />
      <rect className="gd-paper" x={22} y={124} width={44} height={56} rx={3} /><Lines x={29} y={132} w={30} n={5} gap={9} h={3} />
      <text className="gd-t" x={44} y={196} textAnchor="middle">扫描件 / 图片</text>
      <Arrow d="M76 152h40M110 146l7 6-7 6" />
      <rect className="gd-card on" x={128} y={130} width={96} height={44} rx={8} /><text className="gd-t" x={176} y={148} textAnchor="middle">离线 OCR</text><text className="gd-t" x={176} y={163} textAnchor="middle">中文 · 英文</text>
      <Arrow d="M234 152h40M268 146l7 6-7 6" />
      <rect className="gd-paper" x={286} y={124} width={44} height={56} rx={3} /><Lines x={293} y={132} w={30} n={5} gap={9} h={3} /><rect className="gd-hit" x={293} y={141} width={20} height={5} />
      <text className="gd-t" x={308} y={196} textAnchor="middle">可搜索 PDF</text>
      <text className="gd-t" x={358} y={148} textAnchor="middle">或 TXT</text><text className="gd-t" x={358} y={163} textAnchor="middle">Word</text>
    </Svg>
  );
}

export function ToolsDiagram() {
  const items = ["合并", "拆分", "压缩", "水印页码", "加密", "解密", "图片合并", "扫描风格"];
  return (
    <Svg label="其他 PDF 工具示意：合并、拆分、压缩、水印、加密等">
      <rect className="gd-win" x={6} y={6} width={388} height={208} rx={8} />
      {items.map((n, i) => {
        const x = 20 + (i % 4) * 92, y = 22 + Math.floor(i / 4) * 94;
        return <g key={n}><rect className="gd-card" x={x} y={y} width={84} height={82} rx={8} /><rect className="gd-ico" x={x + 30} y={y + 14} width={24} height={24} rx={6} /><text className="gd-t" x={x + 42} y={y + 62} textAnchor="middle">{n}</text></g>;
      })}
    </Svg>
  );
}

export function PrivacyDiagram() {
  return (
    <Svg label="隐私示意：文件只在本机处理，不上传">
      <rect className="gd-win" x={6} y={6} width={388} height={208} rx={8} />
      <rect className="gd-card on" x={50} y={40} width={170} height={110} rx={10} />
      <rect className="gd-paper" x={66} y={56} width={38} height={48} rx={2} /><Lines x={72} y={65} w={26} n={4} gap={8} h={3} />
      <rect className="gd-btn" x={118} y={62} width={86} height={22} rx={5} /><text className="gd-t on" x={161} y={77} textAnchor="middle">DocBox</text>
      <text className="gd-t" x={135} y={134} textAnchor="middle">这台电脑</text>
      <path className="gd-off" d="M238 95h56" strokeDasharray="4 4" />
      <circle className="gd-offc" cx={266} cy={95} r={11} /><path className="gd-offx" d="M261 90l10 10M271 90l-10 10" />
      <rect className="gd-drop" x={312} y={63} width={52} height={64} rx={8} />
      <text className="gd-t" x={338} y={99} textAnchor="middle">外部</text>
      <text className="gd-t" x={200} y={184} textAnchor="middle">读取、处理、保存都在本机，文件不上传</text>
    </Svg>
  );
}
