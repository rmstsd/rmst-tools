import { app, globalShortcut } from 'electron'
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

const gotSingleInstanceLock = app.requestSingleInstanceLock()

if (!gotSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    openManagedWindow('setting')
  })

  app.whenReady().then(() => {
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

    screenOnChange()

    app.on('activate', () => {
      openManagedWindow('setting')
    })
  })
}

app.on('will-quit', () => {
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
