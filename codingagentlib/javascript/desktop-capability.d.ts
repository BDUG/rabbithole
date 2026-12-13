export const FORMAT: 'codingagentlib/desktop-capability-v1';
export const MAX_ACTION_BYTES: number;
export const MAX_OBSERVATION_BYTES: number;
export const MAX_SCREENSHOT_BYTES: number;
export type DesktopAction =
  | {type:'click';screenId:string;screenRevision:string;x:number;y:number;button?:'left'|'middle'|'right'}
  | {type:'type';screenId:string;screenRevision:string;text:string}
  | {type:'press';screenId:string;screenRevision:string;key:string}
  | {type:'scroll';screenId:string;screenRevision:string;x:number;y:number;deltaX:number;deltaY:number};
export type DesktopScreenshot = {screenId:string;revision:string;width:number;height:number;mimeType:'image/png'|'image/jpeg'|'image/webp';dataBase64:string;description?:string};
export interface DesktopCapability {
  captureScreen(options?:{signal?:AbortSignal}):Promise<{format:typeof FORMAT;sessionId:string;status:'denied'|'completed';untrusted:true;screenshot?:DesktopScreenshot}>;
  perform(action:DesktopAction,options?:{signal?:AbortSignal}):Promise<{format:typeof FORMAT;sessionId:string;status:'denied'|'completed';actionType:DesktopAction['type'];untrusted?:true;observation?:Record<string,unknown>}>;
}
export function normalizeAction(value:unknown):DesktopAction;
export function createDesktopCapability(options:{
  sessionId:string;
  capture:(request:{format:typeof FORMAT;sessionId:string},options:{signal?:AbortSignal})=>DesktopScreenshot|Promise<DesktopScreenshot>;
  approve:(request:{format:typeof FORMAT;sessionId:string;action:{type:'screenshot'}|DesktopAction},options:{signal?:AbortSignal})=>boolean|Promise<boolean>;
  execute:(request:{format:typeof FORMAT;sessionId:string;action:DesktopAction},options:{signal?:AbortSignal})=>Record<string,unknown>|Promise<Record<string,unknown>>;
  onEvent?:(event:Record<string,unknown>)=>void|Promise<void>;
}):DesktopCapability;
