// The app keeps the pipe open for the lifetime of this feed. Credentials never enter
// argv, the browser or the snapshot directory. Closing the app closes the pipe.
import { createInterface } from 'node:readline';

const input = createInterface({ input: process.stdin });
let firstLine=true, latestSymbols;
const listeners=new Set();
// Commands a view sends through Dashledge.command(), as the manifest declares them.
const commandListeners=new Map();
export function onCommand(name,fn){commandListeners.set(name,fn);}
input.on("line",line=>{
  if(firstLine){firstLine=false;return}
  const {symbols,command,args}=JSON.parse(line);
  if(typeof command==='string')commandListeners.get(command)?.(args);
  if(Array.isArray(symbols)){latestSymbols=symbols;for(const fn of listeners)fn(symbols)}
});
export function onWatchlist(fn){listeners.add(fn);if(latestSymbols)fn(latestSymbols)}
export const context = await new Promise((resolve, reject) => {
  input.once('line', line => {
    try { resolve(JSON.parse(line)); } catch (error) { reject(error); }
  });
  input.once('close', () => process.exit(0));
});
