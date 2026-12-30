// 水印与页码的文字。
export const STAMP_TEXT = {
  mark: "水印", text: "文字", none: "不添加",
  presetOne: "居中淡印", presetFour: "四处标记", presetAll: "斜向铺满",
  count: "数量", countUnit: " 个", size: "大小", opacity: "透明度", angle: "角度", font: "字体", position: "位置",
  image: "图片水印", imagePick: "选择 Logo 或印章", imageClear: "清除", imageOpacity: "图片透明度",
  number: "页码", format: "格式", from: "从几开始", fontSize: "字号", total: "“共 N 页”的 N", totalNumbered: "编了号的页数", totalAll: "文件总页数",
  edges: "页眉与页脚", header: "页眉", footer: "页脚", align: (name: string) => `${name}对齐`, left: "左", center: "中", right: "右",
  edgeNote: "写 {page} 会换成当前页码，{total} 换成总页数。",
  range: "应用范围", pages: "页面", rangeAll: "全部页面", rangeOdd: "奇数页", rangeEven: "偶数页", rangeCustom: "自己选",
  skip: "跳过前几页", customPages: "哪几页", customHint: "例如 1-3,5,8-", customNote: "按文件里的实际顺序数，第一张是 1。",
  targets: (all: number, chosen: number) => `共 ${all} 页，会处理其中 ${chosen} 页。`,
  templates: "常用设置", templateName: "起个名字", templateSave: "保存现在的设置", templateUse: "用这一套", templateRemove: "删除", templateNote: "保存后点一下就能套用，只存在这台电脑上。",
  preview: "实时预览", previewEmpty: "放进 PDF 后显示真实页面",
};
