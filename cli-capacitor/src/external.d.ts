// Keep these discovery types aligned with cli/src/external.d.ts.

declare module "plist" {
  export function parse(xml: string): unknown;
}

declare module "xcode/lib/parser/pbxproj" {
  export function parse(text: string): unknown;
}
