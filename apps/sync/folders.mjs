import {stablePath} from './core.mjs';

export function folderBase(path, title) {
  const name = String(title || '').normalize('NFC')
    .replace(/[\\/<>:"|?*\p{Cc}\u202a-\u202e\u2066-\u2069]+/gu,' ')
    .replace(/\s+/g,' ').trim();
  let safe = '';
  for (const char of name) {
    if (Buffer.byteLength(safe + char)>180) break;
    safe += char;
  }
  const date = path.split('/').at(-1).match(/^(\d{4}-\d\d-\d\d|undated)/)?.[1];
  if (!date) throw new Error('Invalid archive date');
  return path.slice(0,path.lastIndexOf('/')+1)+date+' - '+(safe.replace(/[. ]+$/,'') || 'Untitled');
}

export function validPath(root,id,path) {
  const leaf = path.split('/').at(-1);
  const date = leaf.match(/^(\d{4}-\d\d-\d\d|undated)-?/)?.[1];
  if(!date) return false;
  const legacy = stablePath(root,{id,recording_at:date});
  return path===legacy || (path===legacy.slice(0,-65)+leaf.slice(date.length) && leaf.startsWith(date+' - ') &&
    !/[\\/<>:"|?*\p{Cc}]/u.test(leaf) && !/[. ]$/.test(leaf));
}

const key = path=>path.normalize('NFC').toLowerCase();
const matches = (path,base)=>key(path)===key(base) ||
  (key(path).startsWith(key(base)) && /^ \(\d+\)$/.test(key(path).slice(key(base).length)));

// Persist the Dropbox folder ID before moving. If a response is lost, the
// folder can be identified without trusting a coincidentally identical title.
export async function renameFolders(entries,db,save,signal) {
  const used = new Set();
  for (const item of Object.values(entries)) {
    if (!item.path) continue;
    if (used.has(key(item.path))) throw new Error('Duplicate checkpoint path');
    used.add(key(item.path));
  }
  let renamed=0;
  for(const item of Object.values(entries)) {
    if (!item.path || (!item.audio && !item.move)) continue;
    const base=folderBase(item.path,item.title);
    if (!item.move && matches(item.path,base)) continue;
    signal?.throwIfAborted();
    let folder;
    if(!item.move) {
      const source=await db.lookup(item.path);
      if(source?.['.tag']!=='folder'||!source.id) throw new Error('Missing source folder');
      let target=base;
      for(let i=2;used.has(key(target)) || await db.lookup(target);i++) target=base+' ('+i+')';
      folder=source;
      item.move={target,id:source.id};
      await save();
    }
    const {target,id}=item.move;
    if (!matches(target,base) || used.has(key(target))) throw new Error('Unsafe folder destination');
    folder ??= await db.lookup(id);
    if(folder?.id!==id || folder['.tag']!=='folder') throw new Error('Folder identity mismatch');
    if(key(folder.path_display)===key(item.path)) {
      const result=await db.rpc('move_v2',{from_path:item.path,to_path:target,autorename:false});
      folder=result.metadata;
    }
    if(folder?.id!==id || key(folder.path_display)!==key(target)) throw new Error('Move verification failed');
    used.delete(key(item.path));
    used.add(key(target));
    item.path=target;
    delete item.move;
    await save();
    renamed++;
  }
  return renamed;
}
