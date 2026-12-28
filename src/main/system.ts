import { app, BrowserWindow, clipboard, dialog, shell } from 'electron'
import { Key, keyboard, providerRegistry } from '@nut-tree-fork/nut-js'
import logger from 'electron-log'
import { resolveEnvPath } from 'env-path-resolver'
import { execFile, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { basename } from 'node:path'
import { promisify } from 'node:util'
import SelectionHook, { type SelectionHookInstance } from 'selection-hook'
import { STORE_KEYS, deleteStoreValue, getStoreValue, setStoreValue } from './store'
import type { NamesTree, SettingData } from './types'
import { getManagedWindow, hideWindowByKey, openManagedWindow } from './windows'

keyboard.config.autoDelayMs = 0
providerRegistry.getKeyboard().setKeyboardDelay(0)

const execFileAsync = promisify(execFile)
let selectionHook: SelectionHookInstance | null = null

const DEFAULT_SETTING: Required<Omit<SettingData, 'historyOpenedUrls'>> = {
  cmdPath: '',
  editorPaths: [],
  projectPaths: [],
  notes: []
}

export function getSetting(): SettingData {
  return {
    ...DEFAULT_SETTING,
    ...getStoreValue<SettingData | null>(STORE_KEYS.setting, null)
  }
}

export function saveSetting(settingData: SettingData): void {
  setStoreValue(STORE_KEYS.setting, {
    ...DEFAULT_SETTING,
    ...settingData
  })
}

export async function importSetting(): Promise<void> {
  const { canceled, filePaths } = await dialog.showOpenDialog({
    properties: ['openFile'],
    filters: [{ name: 'JSON', extensions: ['json'] }]
  })

  if (canceled || !filePaths[0]) {
    throw new Error('已取消导入')
  }

  const content = await readFile(filePaths[0], 'utf-8')
  saveSetting(JSON.parse(content) as SettingData)
}

export async function exportSetting(): Promise<void> {
  const { canceled, filePath } = await dialog.showSaveDialog({
    defaultPath: 'cfg-2.json',
    filters: [{ name: 'JSON', extensions: ['json'] }]
  })

  if (canceled || !filePath) {
    throw new Error('已取消导出')
  }

  await writeFile(filePath, `${JSON.stringify(getSetting(), null, 2)}\n`, 'utf-8')
}

export function clearSettingStore(): void {
  deleteStoreValue(STORE_KEYS.setting)
}

export async function getProjectNamesTree(): Promise<NamesTree[]> {
  const blackList = new Set(['$RECYCLE.BIN', 'System Volume Information'])
  const blackStartWithChar = ['_', '$', '.', '-']
  const projectPaths = getSetting().projectPaths ?? []
  const result: NamesTree[] = []

  for (const projectPath of projectPaths) {
    if (!existsSync(projectPath)) {
      continue
    }

    try {
      const children = (await readdir(projectPath, { withFileTypes: true }))
        .map(item => item.name)
        .filter(name => !blackList.has(name))
        .filter(name => !blackStartWithChar.some(char => name.startsWith(char)))

      result.push({
        name: projectPath.replace(/\\/g, '/'),
        children
      })
    } catch {
      continue
    }
  }

  return result
}

export async function openFolderEditor(projectPath: string, editorPath: string): Promise<void> {
  if (!projectPath || !editorPath) {
    throw new Error('缺少项目路径或编辑器命令')
  }

  await new Promise<void>((resolvePromise, reject) => {
    const child = spawn(editorPath, [projectPath], {
      detached: true,
      shell: true,
      stdio: 'ignore',
      windowsHide: true
    })

    child.on('error', reject)
    child.unref()
    resolvePromise()
  })
}

export async function openWithTerminal(projectPath: string): Promise<void> {
  if (!projectPath) {
    throw new Error('缺少项目路径')
  }

  const title = basename(projectPath)
  await new Promise<void>((resolvePromise, reject) => {
    const child = spawn('wt', ['-d', projectPath, '--title', title, '--suppressApplicationTitle'], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    })

    child.on('error', reject)
    child.unref()
    resolvePromise()
  })
}

export async function openInExplorer(inputPath: string): Promise<void> {
  const normalizedPath = resolveEnvPath(inputPath)

  shell.showItemInFolder(normalizedPath)
}

export async function killPort(port: number): Promise<boolean> {
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error('端口号无效')
  }

  if (process.platform === 'win32') {
    const { stdout } = await execFileAsync('netstat', ['-ano'], { windowsHide: true })
    const portSuffix = `:${port}`
    const pids = new Set<string>()

    for (const line of stdout.split(/\r?\n/)) {
      const parts = line.trim().split(/\s+/)
      if (parts.length >= 5 && parts[1]?.endsWith(portSuffix)) {
        pids.add(parts[4])
      }
    }

    for (const pid of pids) {
      await execFileAsync('taskkill', ['/F', '/PID', pid], { windowsHide: true })
    }

    return true
  }

  const { stdout } = await execFileAsync('sh', ['-c', `lsof -t -i:${port}`])
  for (const pid of stdout.split(/\r?\n/).filter(Boolean)) {
    await execFileAsync('kill', ['-9', pid])
  }

  return true
}

export async function copyAndPaste(content: string): Promise<void> {
  const startedAt = performance.now()
  clipboard.writeText(content)
  const clipboardDurationMs = Math.round(performance.now() - startedAt)

  const hideStartedAt = performance.now()
  hideWindowByKey('quickInput')
  const hideDurationMs = Math.round(performance.now() - hideStartedAt)

  try {
    const keyStartedAt = performance.now()
    await sendKeys(Key.V)
    logger.info('[quick-input] paste completed', {
      contentLength: content.length,
      clipboardDurationMs,
      hideDurationMs,
      keyDurationMs: Math.round(performance.now() - keyStartedAt),
      totalDurationMs: Math.round(performance.now() - startedAt)
    })
  } catch (error) {
    logger.error('[quick-input] paste failed', {
      contentLength: content.length,
      clipboardDurationMs,
      hideDurationMs,
      totalDurationMs: Math.round(performance.now() - startedAt),
      error
    })
    throw error
  }
}

export async function getSelectedText(): Promise<string> {
  const selection = getSelectionHook().getCurrentSelection()

  return selection?.text.trim() ?? ''
}

export function cleanupSelectionHook(): void {
  selectionHook?.cleanup()
  selectionHook = null
}

export async function openExplorerFromSelection(): Promise<void> {
  const text = await getSelectedText()
  if (text) {
    await openInExplorer(text)
  }
}

export function getPackageInfo(): Record<string, string> {
  return {
    name: app.getName(),
    version: app.getVersion(),
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node
  }
}

export function getQuickInputWindow(): BrowserWindow | undefined {
  return getManagedWindow('quickInput')
}

function getSelectionHook(): SelectionHookInstance {
  if (selectionHook?.isRunning()) {
    return selectionHook
  }

  selectionHook?.cleanup()
  selectionHook = new SelectionHook()
  selectionHook.on('error', error => {
    console.warn('[selection-hook]', error.message)
  })

  const started = selectionHook.start({
    selectionPassiveMode: true,
    enableClipboard: true
  })

  if (!started) {
    selectionHook.cleanup()
    selectionHook = null
    throw new Error('启动划词监听失败')
  }

  return selectionHook
}

async function sendKeys(key: Key): Promise<void> {
  const modifierKey = process.platform === 'darwin' ? Key.LeftSuper : Key.LeftControl
  await keyboard.type(modifierKey, key)
}
