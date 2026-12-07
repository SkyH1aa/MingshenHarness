import type { InterfaceStyle } from "../../../shared/ui-preferences";

const appearances = {
  simple: {
    zh: {
      name: "简约",
      day: "日间 · 柔白",
      dayDetail: "柔白纸面与清晰的石墨文字",
      night: "夜间 · 墨黑",
      nightDetail: "墨黑阅读面与中性明度层次",
    },
    en: {
      name: "Simple",
      day: "Day · Soft white",
      dayDetail: "Paper surfaces and crisp graphite text",
      night: "Night · Ink",
      nightDetail: "Ink reading surfaces and neutral contrast",
    },
  },
  orbit: {
    zh: {
      name: "光轨",
      day: "日间 · 朱红",
      dayDetail: "朱红橙色反射珐琅面",
      night: "夜间 · 赛博",
      nightDetail: "深色反射金属与青紫信号",
    },
    en: {
      name: "Light Trails",
      day: "Day · Vermilion",
      dayDetail: "Reflective enamel with vermilion and orange accents",
      night: "Night · Cyber",
      nightDetail: "Dark reflective metal with cyan and violet accents",
    },
  },
  liangyi: {
    zh: {
      name: "两仪",
      day: "日间 · 纯白",
      dayDetail: "纯白底色、墨色文字与细线边界",
      night: "夜间 · 纯黑",
      nightDetail: "纯黑底色、白色文字与清晰层次",
    },
    en: {
      name: "Liangyi",
      day: "Day · Pure white",
      dayDetail: "White ground, ink text and fine boundaries",
      night: "Night · Pure black",
      nightDetail: "Black ground, white text and clear hierarchy",
    },
  },
  meizi: {
    zh: {
      name: "魅紫",
      day: "日间 · 绯粉",
      dayDetail: "浅粉底色与玫瑰色操作信号",
      night: "夜间 · 荧紫",
      nightDetail: "深暗紫色底面与荧光紫色信号",
    },
    en: {
      name: "Meizi",
      day: "Day · Rose",
      dayDetail: "Pale pink ground with rose accents",
      night: "Night · Ultraviolet",
      nightDetail: "Deep purple ground with fluorescent violet accents",
    },
  },
} as const;

export function interfaceStyleCopy(style: InterfaceStyle, english: boolean) {
  return appearances[style][english ? "en" : "zh"];
}
