export function createImageScheduleApi({
  baseUrl = import.meta.env.VITE_IMAGE_API_URL || import.meta.env.VITE_VIDEO_API_URL || '',
  repository,
  getToken,
  fetchImpl = (...args) => fetch(...args)
}) {
  const root = baseUrl.trim().replace(/\/+$/, '')
  const query = new URLSearchParams(repository).toString()
  const batchPath = id => `/image/batches/${encodeURIComponent(id)}`
  function checkRepository(batch) {
    if (!['owner', 'repo', 'branch'].every(key => batch.repository?.[key] === repository[key]))
      throw new Error('预约服务仓库与当前仓库不一致，请检查服务配置')
    return batch
  }
  function assertReady() {
    if (!root) throw new Error('尚未配置图片预约服务地址')
    const token = getToken()
    if (!token) throw new Error('登录已失效，请重新登录')
    return token
  }
  async function request(path, method = 'GET', body) {
    const token = assertReady()
    const response = await fetchImpl(`${root}${path}?${query}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { 'Content-Type': 'application/json' } : {})
      },
      ...(body ? { body: JSON.stringify(body) } : {})
    })
    const result = await response.json()
    if (!response.ok)
      throw new Error(result?.error?.message || `预约请求失败（${response.status}）`)
    return result
  }
  const batchRequest = async (...args) => checkRepository(await request(...args))
  return {
    configured: !!root,
    assertReady,
    createBatch: body => batchRequest('/image/batches', 'POST', body),
    listBatches: async () => {
      const result = await request('/image/batches')
      result.batches.forEach(checkRepository)
      return result
    },
    getBatch: id => batchRequest(batchPath(id)),
    getUpload: (id, fileIds) => request(`${batchPath(id)}/upload`, 'POST', { fileIds }),
    complete: id => batchRequest(`${batchPath(id)}/complete`, 'POST'),
    reschedule: (id, revision, scheduledAt) =>
      batchRequest(`${batchPath(id)}/schedule`, 'PATCH', { revision, scheduledAt }),
    cancel: (id, revision) => batchRequest(`${batchPath(id)}/cancel`, 'POST', { revision }),
    retry: id => batchRequest(`${batchPath(id)}/retry`, 'POST'),
    getReceipt: id => batchRequest(`${batchPath(id)}/receipt`)
  }
}
