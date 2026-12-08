// scripts/build-web.mjs が、検査済みの部品データ（JSON）に置き換える
declare module "virtual:catalog" {
  import type { Catalog } from "../catalog/schema.js";
  const catalog: Catalog;
  export default catalog;
}
