// 原图只保存在本机 IndexedDB；不使用即时上传的成功缓存或本地删除回执。
export function createImageScheduleCache(repository) {
  const scope = JSON.stringify(repository)
  let opening
  function database() {
    opening ||= new Promise((resolve, reject) => {
      const request = globalThis.indexedDB.open('studio-image-schedule', 1)
      request.onupgradeneeded = () =>
        request.result.createObjectStore('sessions', { keyPath: 'idempotencyKey' })
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(new Error('无法保存预约原图，请检查浏览器存储空间'))
    })
    return opening
  }
  return {
    async remove(idempotencyKey) {
      const db = await database()
      return new Promise((resolve, reject) => {
        const transaction = db.transaction('sessions', 'readwrite')
        transaction.objectStore('sessions').delete(idempotencyKey)
        transaction.oncomplete = resolve
        transaction.onerror = () => reject(transaction.error)
      })
    },
    async list() {
      const db = await database()
      return new Promise((resolve, reject) => {
        const request = db.transaction('sessions').objectStore('sessions').getAll()
        request.onsuccess = () => resolve(request.result.filter(record => record.scope === scope))
        request.onerror = () => reject(request.error)
      })
    },
    async save(record) {
      const db = await database()
      return new Promise((resolve, reject) => {
        const transaction = db.transaction('sessions', 'readwrite')
        transaction.objectStore('sessions').put({ ...record, scope })
        transaction.oncomplete = resolve
        transaction.onerror = () => reject(new Error('预约原图保存失败，请检查浏览器存储空间'))
        transaction.onabort = () => reject(new Error('预约原图保存中断，请重试'))
      })
    }
  }
}
