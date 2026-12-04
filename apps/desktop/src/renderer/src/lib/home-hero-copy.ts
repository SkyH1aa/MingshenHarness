export const homeHeroCopy = [
  ["从一句目标开始", "Start with a goal"],
  ["把想法变成下一步", "Give your idea a next step"],
  ["先理清，再动手", "Get clear, then get going"],
  ["让复杂的事有条理", "Bring clarity to the complex"],
  ["今天，推进一点", "Move something forward today"],
  ["有个想法？一起试试", "Got an idea? Let's try it"],
  ["从这里，继续向前", "Pick up from here"],
  ["把问题拆小一点", "Break the problem down"],
  ["留点空间给好想法", "Make space for a good idea"],
  ["下一步，由你开始", "Your next step starts here"],
  ["一起，把事情做好", "Let's make it work"],
] as const;

export function getHomeHeroTitles(locale: "zh-CN" | "en"): readonly string[] {
  return homeHeroCopy.map((pair) => pair[locale === "en" ? 1 : 0]);
}

export function homeBrandCopy(locale: "zh-CN" | "en") {
  return locale === "en"
    ? {
        menu: "Mingshen appearance",
        show: "Show Haiming signature",
        replay: "Replay Haiming signature",
        hide: "Hide signature",
        close: "Close appearance menu",
      }
    : {
        menu: "Mingshen 外观",
        show: "查看 Haiming 签名",
        replay: "重播 Haiming 签名",
        hide: "隐藏签名",
        close: "关闭外观菜单",
      };
}
