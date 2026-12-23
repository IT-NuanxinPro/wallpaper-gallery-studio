import { createRouter, createWebHistory } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import { useConfigStore } from '@/stores/config'
import { isLocalCollectionEnabled } from '@/features/local-collection/availability'
import { isImageScheduleEnabled } from '@/features/image-schedule/domain'

// 路由配置
const workspaceRoutes = [
  ...(isImageScheduleEnabled()
    ? [
        {
          path: 'image-schedule',
          name: 'ImageSchedule',
          component: () => import('@/features/image-schedule/ImageScheduleView.vue'),
          meta: { requiresAuth: true }
        }
      ]
    : []),
  ...(import.meta.env.DEV && isLocalCollectionEnabled()
    ? [
        {
          path: 'local-collection',
          name: 'LocalCollection',
          component: () => import('@/features/local-collection/LocalCollectionView.vue'),
          meta: { requiresAuth: true }
        }
      ]
    : []),
  {
    path: 'upload',
    name: 'Upload',
    component: () => import('@/views/UploadView.vue'),
    meta: { requiresAuth: true }
  },
  {
    path: 'video-upload',
    name: 'VideoUpload',
    component: () => import('@/views/VideoUploadView.vue'),
    meta: { requiresAuth: true }
  },
  {
    path: 'history',
    name: 'History',
    component: () => import('@/views/HistoryView.vue'),
    meta: { requiresAuth: true }
  },
  {
    path: 'settings',
    name: 'Settings',
    component: () => import('@/views/SettingsView.vue'),
    meta: { requiresAuth: true }
  },
  {
    path: 'ai-assistant',
    name: 'AIAssistant',
    component: () => import('@/views/AIAssistantView.vue'),
    meta: { requiresAuth: true }
  }
]

const routes = [
  {
    path: '/',
    redirect: '/login'
  },
  {
    path: '/login',
    name: 'Login',
    component: () => import('@/views/LoginView.vue'),
    meta: { requiresAuth: false }
  },
  {
    path: '/callback',
    name: 'Callback',
    component: () => import('@/views/CallbackView.vue'),
    meta: { requiresAuth: false }
  },
  {
    path: '/',
    component: () => import('@/components/MainLayout.vue'),
    meta: { requiresAuth: true },
    children: workspaceRoutes
  }
]

const router = createRouter({
  history: createWebHistory(),
  routes
})

// 路由守卫
router.beforeEach(async (to, from, next) => {
  const authStore = useAuthStore()
  const configStore = useConfigStore()

  if (to.meta.requiresAuth && !configStore.isConfigured) {
    next({ name: 'Login', query: { setup: '1', redirect: to.fullPath } })
    return
  }

  // 需要认证的页面
  if (to.meta.requiresAuth && !authStore.isAuthenticated) {
    next({ name: 'Login', query: { redirect: to.fullPath } })
    return
  }

  // 首次进入远端页面时预取仓库权限，本地采集页只读取本机数据。
  if (
    to.meta.requiresAuth &&
    to.name !== 'LocalCollection' &&
    authStore.isAuthenticated &&
    !authStore.permissionChecked &&
    !from.name // 只在首次加载时检查，不在页面间导航时检查
  ) {
    const { owner, repo } = configStore.config
    if (owner && repo) {
      // 异步检查权限，不阻塞页面加载
      authStore.checkPermission(owner, repo).catch(err => {
        console.warn('权限检查失败:', err)
      })
    }
  }

  next()
})

export default router
