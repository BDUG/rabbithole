export interface DatabaseCommand {op:string; namespace:string; [key:string]:unknown}
export interface DatabaseResult {[key:string]:unknown}
export class DatabaseClient {
  constructor(options:{namespace:string;transport?:(command:DatabaseCommand)=>Promise<DatabaseResult>;endpoint?:string;fetch?:typeof fetch});
  command(op:string,args?:Record<string,unknown>):Promise<DatabaseResult>;
  get(id:string):Promise<DatabaseResult>;
  put(id:string,properties?:Record<string,unknown>,options?:{vector?:number[];expectedRevision?:number}):Promise<DatabaseResult>;
  delete(id:string,expectedRevision?:number):Promise<DatabaseResult>;
  search(vector:number[],limit?:number):Promise<DatabaseResult>;
  link(source:string,target:string,label:string,properties?:Record<string,unknown>):Promise<DatabaseResult>;
  edges(options?:{source?:string;target?:string;label?:string;after?:[string,string,string];limit?:number}):Promise<DatabaseResult>;
  unlink(source:string,target:string,label:string):Promise<DatabaseResult>;
  traverse(id:string,options?:{depth?:number;limit?:number;label?:string}):Promise<DatabaseResult>;
}
