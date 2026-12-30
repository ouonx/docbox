// 弹窗的文字。
export const PASSWORD_TEXT = {
  title: (name: string) => `${name} 有密码`,
  hint: "输入打开密码",
  wrong: "密码不对，再试一次。",
  note: "密码只在这台电脑上用，不会保存。",
  all: (count: number) => `其他 ${count} 个加密文件也用这个密码`,
  cancel: "取消", open: "打开", ok: "确定",
};

export const FIND_TEXT = {
  title: "你想做什么？",
  hint: "输入工具名，例如 压缩",
  label: "查找工具",
  none: "没有这个工具，换个词试试",
  locked: "需要 Office 或 WPS",
  close: "关闭",
};

export const PREVIEW_TEXT = {
  label: "文件预览", close: "关闭预览", none: "未选择文件", open: "打开结果", reveal: "打开所在位置", folder: "打开文件夹",
};
