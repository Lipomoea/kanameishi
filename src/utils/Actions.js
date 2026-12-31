import { useSettingsStore } from '@/stores/settings'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { isTauri } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-shell'
import { chimeUrls } from './Urls'

let settingsStore

export const sendMyNotification = (title, body, icon = '') => {
  if (!settingsStore) settingsStore = useSettingsStore()
  const silent = settingsStore.mainSettings.muteNotification
  if ('Notification' in window && Notification.permission == 'granted' && !settingsStore.mainSettings.gameMode) {
    const notification = new Notification(title, { body, icon, silent })
    notification.onclick = () => window.focus()
  }
}

export const focusWindow = async () => {
  if (!settingsStore) settingsStore = useSettingsStore()
  if (isTauri() && !settingsStore.mainSettings.gameMode) {
    await getCurrentWindow().show()
    await getCurrentWindow().unminimize()
    await getCurrentWindow().setFocus()
  }
}

const playAudioUntilEnd = (audio, volume) => new Promise((resolve, reject) => {
  const cleanup = () => {
    audio.removeEventListener('ended', finish)
    audio.removeEventListener('error', fail)
  }
  const finish = () => {
    cleanup()
    resolve()
  }
  const fail = error => {
    cleanup()
    reject(error)
  }

  audio.volume = volume
  audio.addEventListener('ended', finish, { once: true })
  audio.addEventListener('error', fail, { once: true })
  try {
    Promise.resolve(audio.play()).catch(fail)
  } catch (error) {
    fail(error)
  }
})

export const playSound = async type => {
  if (!settingsStore) settingsStore = useSettingsStore()
  const soundEffect = settingsStore.mainSettings.soundEffect
  const url =
    chimeUrls.custom[type] ||
    chimeUrls.general[type] ||
    chimeUrls[soundEffect][type]
  const volume = settingsStore.mainSettings.masterVolume / 100

  try {
    await playAudioUntilEnd(new Audio(url), volume)
  } catch (_) {
    let objectUrl
    try {
      const response = await fetch(url)
      const blob = await response.blob()
      objectUrl = URL.createObjectURL(blob)
      await playAudioUntilEnd(new Audio(objectUrl), volume)
    } catch (_) {
      console.log('不支持的音频')
    } finally {
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }
}

export const playSoundsSequentially = async (sounds, interval = 0) => {
  for (const [index, sound] of sounds.entries()) {
    await playSound(sound)
    if (index < sounds.length - 1 && interval > 0) {
      await new Promise(resolve => setTimeout(resolve, interval))
    }
  }
}

export const openUrl = url => {
  isTauri() ? open(url) : window.open(url, '_blank')
}
