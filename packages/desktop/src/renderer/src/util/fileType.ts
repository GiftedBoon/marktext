import {
  getDocumentKind,
  hasCodeExtension,
  hasCsvExtension,
  hasSupportedDocumentExtension,
  type DocumentKind
} from 'common/filesystem/documentExtensions'

export type { DocumentKind }

export const isCsvFilename = (filename: string): boolean => {
  if (!filename) return false
  if (typeof window !== 'undefined' && typeof window.fileUtils?.hasCsvExtension === 'function') {
    return window.fileUtils.hasCsvExtension(filename)
  }
  return hasCsvExtension(filename)
}

export const isCodeFilename = (filename: string): boolean => {
  if (!filename) return false
  if (typeof window !== 'undefined' && typeof window.fileUtils?.hasCodeExtension === 'function') {
    return window.fileUtils.hasCodeExtension(filename)
  }
  return hasCodeExtension(filename)
}

export const isSupportedDocumentFilename = (filename: string): boolean => {
  if (!filename) return false
  if (
    typeof window !== 'undefined' &&
    typeof window.fileUtils?.hasSupportedDocumentExtension === 'function'
  ) {
    return window.fileUtils.hasSupportedDocumentExtension(filename)
  }
  if (typeof window !== 'undefined' && typeof window.fileUtils?.hasMarkdownExtension === 'function') {
    return (
      window.fileUtils.hasMarkdownExtension(filename) ||
      hasCsvExtension(filename) ||
      hasCodeExtension(filename)
    )
  }
  return hasSupportedDocumentExtension(filename)
}

export const resolveDocumentKind = (filename: string): DocumentKind => {
  if (!filename) return 'markdown'
  if (isCsvFilename(filename)) return 'csv'
  if (isCodeFilename(filename)) return 'code'
  return getDocumentKind(filename)
}
