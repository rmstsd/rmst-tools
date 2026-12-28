import { app, BrowserWindow, Menu, nativeImage, screen, shell, Tray } from 'electron'
import type { BrowserWindowConstructorOptions, WebContents } from 'electron'
import { is } from '@electron-toolkit/utils'
import logger from 'electron-log'
import { join } from 'node:path'
import icon from '../../resources/icon.png?asset'
import devIcon from '../../resources/icon-dev.png?asset'
import { STORE_KEYS, getStoreValue, setStoreValue } from './store'
import type { ManagedWindowKey } from './types'
import { getGlobalCaretRect, warmUpCaretHelper } from './koff'
import { GlobalKeyboardListener } from 'node-global-key-listener'
import type { IGlobalKeyEvent } from 'node-global-key-listener'

export const managedWindows = new Map<ManagedWindowKey, BrowserWindow>()
const appIcon = is.dev ? devIcon : icon
let tray: Tray | null = null
let trayContextMenu: Menu | null = null
let allowClose = false
let quickInputAnchorRect: Electron.Rectangle | null = null
let quickInputToggleQueue: Promise<void> = Promise.resolve()
let quickInputKeyboardListening = false
const quickInputKeyboard = new GlobalKeyboardListener()
const quickInputKeyboardListener = (event: IGlobalKeyEvent): boolean => {
  if (event.state !== 'DOWN') {
    return false
  }

  if (event.name !== 'UP ARROW' && event.name !== 'DOWN ARROW' && event.name !== 'ESCAPE' && event.name !== 'RETURN') {
    return false
  }

  const window = managedWindows.get('quickInput')
  if (!window?.isVisible()) {
    return false
  }

  if (event.name === 'ESCAPE') {
    hideWindowByKey('quickInput')
  } else {
    window.webContents.send('Quick_Input_Key', event.name)
  }

  return true
}

export function createManagedWindows(): void {
  createManagedWindow('setting', {
    title: '设置',
    width: 1200,
    height: 800,
    show: false,
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    // expose window controls in Windows/Linux
    ...(process.platform !== 'darwin'
      ? {
          titleBarOverlay: { height: 32, color: '#00000000' }
        }
      : {})
  })

  createManagedWindow('openFolder', {
    width: 800,
    height: 300,
    show: false,
    resizable: false,
    frame: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    autoHideMenuBar: true
  })

  createManagedWindow('quickInput', {
    width: 400,
    height: 200,
    show: false,
    focusable: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    frame: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    autoHideMenuBar: true
  })

  const loudnessWindow = createManagedWindow('loudness', {
    width: 40,
    height: 120,
    focusable: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    frame: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    autoHideMenuBar: true,
    transparent: true,
    opacity: 0
  })
  loudnessWindow.setPosition(20, 20)

  warmUpCaretHelper()
}

export function getManagedWindow(key: ManagedWindowKey): BrowserWindow | undefined {
  return managedWindows.get(key)
}

export function openManagedWindow(key: ManagedWindowKey): BrowserWindow {
  const window = mustGetWindow(key)

  if (window.isMinimized()) {
    window.restore()
  }

  window.show()
  window.focus()
  return window
}

export function hideWindowByKey(key: ManagedWindowKey): void {
  managedWindows.get(key)?.hide()
  if (key === 'quickInput') {
    stopQuickInputKeyboard()
    quickInputAnchorRect = null
  }
}

export function hideWindowForWebContents(webContents: WebContents): void {
  const window = BrowserWindow.fromWebContents(webContents)
  window?.hide()
  if (window && getManagedWindowKey(window) === 'quickInput') {
    stopQuickInputKeyboard()
    quickInputAnchorRect = null
  }
}

export function setWindowSizeForWebContents(webContents: WebContents, width?: number, height?: number): void {
  const window = BrowserWindow.fromWebContents(webContents)
  if (!window) {
    return
  }

  const [currentWidth, currentHeight] = window.getContentSize()
  window.setContentSize(Math.ceil(width ?? currentWidth), Math.ceil(height ?? currentHeight))

  if (getManagedWindowKey(window) === 'quickInput' && quickInputAnchorRect) {
    positionWindowNearAnchor(window, quickInputAnchorRect)
  }
}

export function toggleOpenFolderWindow(): void {
  const window = mustGetWindow('openFolder')

  if (window.isVisible() && window.isFocused()) {
    window.hide()
    return
  }

  positionOpenFolderWindow(window)
  window.show()
  window.focus()
}

export function toggleQuickInputWindow(): Promise<void> {
  const requestedAt = performance.now()
  logger.info('[quick-input] toggle requested')

  const togglePromise = quickInputToggleQueue.then(async () => {
    const startedAt = performance.now()
    const window = mustGetWindow('quickInput')
    logger.info('[quick-input] toggle started', {
      queueDelayMs: Math.round(startedAt - requestedAt),
      visible: window.isVisible()
    })

    if (window.isVisible()) {
      hideWindowByKey('quickInput')
      logger.info('[quick-input] window hidden', { durationMs: Math.round(performance.now() - startedAt) })
      return
    }

    const positionStartedAt = performance.now()
    await positionQuickInputWindow(window)
    if (window.isDestroyed()) {
      logger.warn('[quick-input] window was destroyed while positioning')
      return
    }

    const positionDurationMs = Math.round(performance.now() - positionStartedAt)
    window.setAlwaysOnTop(true)
    window.show()
    startQuickInputKeyboard()
    logger.info('[quick-input] window shown', {
      positionDurationMs,
      totalDurationMs: Math.round(performance.now() - startedAt)
    })
  })

  togglePromise.catch(error => {
    logger.error('[quick-input] toggle failed', error)
  })

  quickInputToggleQueue = togglePromise.catch(() => undefined)
  return togglePromise
}

function startQuickInputKeyboard(): void {
  if (quickInputKeyboardListening) {
    return
  }

  quickInputKeyboardListening = true
  quickInputKeyboard.addListener(quickInputKeyboardListener).catch(error => {
    quickInputKeyboardListening = false
    quickInputKeyboard.removeListener(quickInputKeyboardListener)
    console.error('[quick-input-keyboard]', error)
  })
}

function stopQuickInputKeyboard(): void {
  if (!quickInputKeyboardListening) {
    return
  }

  quickInputKeyboardListening = false
  quickInputKeyboard.removeListener(quickInputKeyboardListener)
}

export function cleanupQuickInputKeyboard(): void {
  quickInputKeyboard.kill()
}

export function createTray(): void {
  const trayIcon = nativeImage.createFromPath(appIcon)
  trayContextMenu = Menu.buildFromTemplate([
    {
      id: 'setting',
      label: '设置',
      click: () => {
        openManagedWindow('setting')
      }
    },
    { type: 'separator' },
    {
      id: 'restart',
      label: '重启',
      click: () => {
        relaunchApp()
      }
    },
    {
      id: 'quit',
      label: '退出',
      click: () => {
        quitApp()
      }
    }
  ])

  tray = new Tray(trayIcon)
  tray.setToolTip(app.getName())
  tray.setContextMenu(trayContextMenu)

  tray.on('click', () => {
    openManagedWindow('setting')
  })
}

export function getHistoryOpenedUrls(): string[] {
  return getStoreValue<string[]>(STORE_KEYS.historyOpenedUrls, [])
}

export function clearHistoryOpenedUrls(): void {
  setStoreValue(STORE_KEYS.historyOpenedUrls, [])
}

export function quitApp(): void {
  allowClose = true
  app.quit()
}

export function relaunchApp(): void {
  allowClose = true
  app.relaunch()
  app.exit(0)
}

function createManagedWindow(key: ManagedWindowKey, options: BrowserWindowConstructorOptions): BrowserWindow {
  const window = new BrowserWindow({
    icon: appIcon,
    ...options,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false
    }
  })

  managedWindows.set(key, window)
  loadManagedRoute(window, key)

  window.on('unresponsive', () => {
    logger.error('[window] unresponsive', { key })
  })

  window.on('responsive', () => {
    logger.info('[window] responsive', { key })
  })

  window.webContents.on('render-process-gone', (_event, details) => {
    logger.error('[window] renderer process gone', { key, ...details })
  })

  if (key === 'quickInput') {
    window.webContents.on('did-finish-load', () => {
      logger.info('[quick-input] renderer loaded')
    })

    window.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      logger.error('[quick-input] renderer load failed', {
        errorCode,
        errorDescription,
        validatedURL,
        isMainFrame
      })
    })

    window.webContents.on('console-message', details => {
      if (details.level === 'info' && details.message.startsWith('[quick-input]')) {
        logger.info(details.message, {
          sourceId: details.sourceId,
          lineNumber: details.lineNumber
        })
      } else if (details.level === 'warning') {
        logger.warn('[quick-input] renderer warning', {
          message: details.message,
          sourceId: details.sourceId,
          lineNumber: details.lineNumber
        })
      } else if (details.level === 'error') {
        logger.error('[quick-input] renderer error', {
          message: details.message,
          sourceId: details.sourceId,
          lineNumber: details.lineNumber
        })
      }
    })
  }

  window.on('close', event => {
    if (allowClose) {
      return
    }

    event.preventDefault()
    window.hide()
  })

  window.on('focus', () => {
    window.webContents.send('Window_Focus_Changed', true)
  })

  window.on('blur', () => {
    window.webContents.send('Window_Focus_Changed', false)
  })

  window.webContents.setWindowOpenHandler(details => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  return window
}

function loadManagedRoute(window: BrowserWindow, key: ManagedWindowKey): void {
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    void window.loadURL(`${process.env['ELECTRON_RENDERER_URL']}/#${key}`)
    return
  }

  void window.loadFile(join(__dirname, '../renderer/index.html'), { hash: key })
}

function positionOpenFolderWindow(window: BrowserWindow): void {
  const display = screen.getPrimaryDisplay()
  const [width] = window.getSize()
  const x = Math.round(display.workArea.x + display.workArea.width / 2 - width / 2)
  const y = Math.round(display.workArea.y + display.workArea.height / 4)

  window.setPosition(x, y)
}

async function positionQuickInputWindow(window: BrowserWindow): Promise<void> {
  const caretRect = await getGlobalCaretRect()

  if (caretRect) {
    quickInputAnchorRect = screenPhysicalRectToDip(caretRect)
    positionWindowNearAnchor(window, quickInputAnchorRect)
    return
  }

  const cursor = screen.getCursorScreenPoint()
  quickInputAnchorRect = { ...cursor, width: 1, height: 1 }
  positionWindowNearAnchor(window, quickInputAnchorRect)
}

function positionWindowNearAnchor(window: BrowserWindow, anchorRect: Electron.Rectangle): void {
  const [width, height] = window.getSize()
  const position = getPopupPositionNearRect(anchorRect, width, height)

  window.setPosition(position.x, position.y)
}

function screenPhysicalRectToDip(rect: Electron.Rectangle): Electron.Rectangle {
  if (process.platform !== 'win32' && process.platform !== 'linux') {
    return rect
  }

  return screen.screenToDipRect(null, rect)
}

function getPopupPositionNearRect(anchorRect: Electron.Rectangle, popupWidth: number, popupHeight: number): Electron.Point {
  const gap = 6
  const display = screen.getDisplayMatching(anchorRect)
  const workArea = display.workArea
  const maxX = workArea.x + workArea.width - popupWidth
  const maxY = workArea.y + workArea.height - popupHeight

  let x = anchorRect.x
  let y = anchorRect.y + anchorRect.height + gap

  if (y > maxY) {
    y = anchorRect.y - popupHeight - gap
  }

  return {
    x: Math.round(clamp(x, workArea.x, maxX)),
    y: Math.round(clamp(y, workArea.y, maxY))
  }
}

function clamp(value: number, min: number, max: number): number {
  if (max < min) {
    return min
  }

  return Math.min(Math.max(value, min), max)
}

function getManagedWindowKey(window: BrowserWindow): ManagedWindowKey | null {
  for (const [key, managedWindow] of managedWindows) {
    if (managedWindow === window) {
      return key
    }
  }

  return null
}

function mustGetWindow(key: ManagedWindowKey): BrowserWindow {
  const window = managedWindows.get(key)

  if (!window) {
    throw new Error(`窗口未创建：${key}`)
  }

  return window
}
