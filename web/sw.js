// Retire the old public browser shell. Leave private files and other caches alone.
self.addEventListener('install',event=>event.waitUntil(self.skipWaiting()));
self.addEventListener('activate',event=>event.waitUntil((async()=>{
  const keys=await caches.keys();
  await Promise.all(keys.filter(key=>key.startsWith('personal-')).map(key=>caches.delete(key)));
  await self.registration.unregister();
})()));
