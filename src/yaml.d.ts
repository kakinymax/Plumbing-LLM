// wrangler の Text ルールで、YAML を文字列として読み込む
declare module "*.yaml" {
  const text: string;
  export default text;
}
