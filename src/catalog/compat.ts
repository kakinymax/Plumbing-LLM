import type { Thread } from "../schema.js";
import type { ThreadRule } from "./schema.js";

/**
 * 上流の出口と下流の入口がつながるか。つながるなら使う組み合わせ規則を返す。
 * おす・めすが逆であること、呼び径が同じこと、規則表に載っていることが条件。
 */
export function findRule(outlet: Thread, inlet: Thread, rules: readonly ThreadRule[]): ThreadRule | undefined {
  if (outlet.gender === inlet.gender) return undefined;
  if (outlet.nominalSize !== inlet.nominalSize) return undefined;
  const male = outlet.gender === "male" ? outlet : inlet;
  const female = outlet.gender === "male" ? inlet : outlet;
  return rules.find((r) => r.male === male.standard && r.female === female.standard);
}

export const canConnect = (outlet: Thread, inlet: Thread, rules: readonly ThreadRule[]): boolean =>
  findRule(outlet, inlet, rules) !== undefined;
