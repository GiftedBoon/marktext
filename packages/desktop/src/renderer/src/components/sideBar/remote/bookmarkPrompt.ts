import { ElMessageBox } from 'element-plus'

type Translate = (key: string, params?: Record<string, unknown>) => string

const MAX_LABEL_LENGTH = 100

/** Asks for a bookmark label; resolves to null when the user cancels. */
export const promptBookmarkLabel = async(t: Translate, initialLabel: string): Promise<string | null> => {
  try {
    const { value } = await ElMessageBox.prompt(
      t('sideBar.remote.bookmarks.namePrompt'),
      t('sideBar.remote.bookmarks.title'),
      {
        inputValue: initialLabel,
        confirmButtonText: t('sideBar.remote.save'),
        cancelButtonText: t('dialog.cancel'),
        inputValidator: (input: string) => {
          const label = input.trim()
          return (label.length > 0 && label.length <= MAX_LABEL_LENGTH) || t('sideBar.remote.bookmarks.nameInvalid')
        }
      }
    )
    return value.trim()
  } catch {
    return null
  }
}
