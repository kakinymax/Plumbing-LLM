// 市販品の確認の有無。ブラウザでも使うので、zod は読まない（型だけ）
import type { CatalogPart } from "./schema.js";

/**
 * 市販品が確認済みか。一覧（parts.yaml）に手で載せた部品は、よくある市販品の形として確認済みに扱う。
 * 自動で用意した型は、data/evidence.yaml に裏付けがあるときだけ確認済み
 */
export const isConfirmed = (p: Pick<CatalogPart, "origin" | "evidence">): boolean => p.origin === "listed" || p.evidence.length > 0;
