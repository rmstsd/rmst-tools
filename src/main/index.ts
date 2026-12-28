import { app, globalShortcut } from 'electron'
import logger from 'electron-log'
import { electronApp, is } from '@electron-toolkit/utils'
import { registerIpcHandlers } from './ipc'
import { initStore } from './store'
import {
  createManagedWindows,
  createTray,
  openManagedWindow,
  toggleOpenFolderWindow,
  toggleQuickInputWindow,
  quitApp,
  cleanupQuickInputKeyboard
} from './windows'
import { cleanupSelectionHook, openExplorerFromSelection } from './system'
import onBrowserWindowCreated from './onBrowserWindowCreated'
import { cleanupCaretHelper } from './koff'
import { startWindowsVolumeListener, stopWindowsVolumeListener } from './loudness-listener'
import { hideDefaultVolumeOsd, screenOnChange } from './volumeOsd'

logger.transports.file.level = 'info'

const gotSingleInstanceLock = app.requestSingleInstanceLock()
let mainHeartbeat: NodeJS.Timeout | null = null

if (!gotSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    openManagedWindow('setting')
  })

  app.whenReady().then(() => {
    logger.info('[diagnostics] 应用启动', {
      version: app.getVersion(),
      electron: process.versions.electron,
      logPath: logger.transports.file.getFile().path
    })

    electronApp.setAppUserModelId('com.rmst-tools.app')

    if (!is.dev && process.platform === 'win32') {
      app.setLoginItemSettings({
        openAtLogin: true,
        args: ['--flag1', '--flag2']
      })
    }

    onBrowserWindowCreated(app)

    initStore()
    registerIpcHandlers()
    createManagedWindows()
    startWindowsVolumeListener()
    hideDefaultVolumeOsd()
    createTray()
    registerGlobalShortcuts()
    startMainHeartbeat()

    screenOnChange()

    app.on('activate', () => {
      openManagedWindow('setting')
    })
  })
}

app.on('will-quit', () => {
  if (mainHeartbeat) {
    clearInterval(mainHeartbeat)
    mainHeartbeat = null
  }

  cleanupCaretHelper()
  stopWindowsVolumeListener()
  cleanupSelectionHook()
  globalShortcut.unregisterAll()
  cleanupQuickInputKeyboard()
})

app.on('window-all-closed', () => {
  if (process.platform === 'darwin') {
    return
  }
})

function registerGlobalShortcuts() {
  registerGlobalShortcut('Alt+Space', () => {
    toggleOpenFolderWindow()
  })

  registerGlobalShortcut('Alt+V', () => {
    toggleQuickInputWindow().catch(error => console.error('[shortcut:Alt+V]', error))
  })

  registerGlobalShortcut('Alt+E', () => {
    openExplorerFromSelection()
  })
}

function startMainHeartbeat(): void {
  let previousAt = performance.now()

  mainHeartbeat = setInterval(() => {
    const currentAt = performance.now()
    const intervalMs = Math.round(currentAt - previousAt)
    previousAt = currentAt

    if (intervalMs > 3000) {
      logger.warn('[diagnostics] 主进程事件循环延迟', { intervalMs })
    }
  }, 1000)
}

function registerGlobalShortcut(accelerator: string, callback: () => void): void {
  if (!globalShortcut.register(accelerator, callback)) {
    console.error(`[global-shortcut] 注册失败: ${accelerator}，可能已被其他程序占用`)
    return
  }

  console.log(`[global-shortcut] 已注册: ${accelerator}`)
}

process.on('SIGTERM', () => {
  quitApp()
})
