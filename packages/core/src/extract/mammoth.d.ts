declare module "mammoth" {
  export interface MammothInput {
    arrayBuffer?: ArrayBuffer;
    buffer?: Uint8Array;
  }
  export interface MammothMessage {
    type: string;
    message: string;
  }
  export interface MammothResult {
    value: string;
    messages: MammothMessage[];
  }
  export function extractRawText(input: MammothInput): Promise<MammothResult>;
}
