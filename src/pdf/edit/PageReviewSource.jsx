import { useRef } from 'react';
import { useLanguage } from '../../shared/locale.jsx';
import { Button, Loader } from '../../shared/ui.jsx';
import { usePdfCopySource } from '../usePdfCopySource.js';
import './page-review.css';

export const pageProtectionText = {
  annotations: ['含表单、链接或批注', 'Contains a form, link or annotation'],
  referenced: ['链接或文档结构指向此页', 'Referenced by a link or document structure'],
  'numbered-target': ['移除此页会改动固定页码跳转', 'Removal would shift a numbered destination'],
  structure: ['含阅读结构', 'Part of the reading structure'],
  'page-data': ['含此页专用的文档数据', 'Contains page-specific document data'],
  unreadable: ['无法核实此页', 'This page could not be verified'],
  layers: ['PDF 含可选图层', 'This PDF contains optional layers'],
};

function preparationMessage(status, t) {
  if (status === 'signed') return t('这份 PDF 已用数字证书签署。', 'This PDF has a certificate signature.');
  if (status === 'encrypted') return t('请用未加密的 PDF 核对页面。', 'Use an unencrypted copy to review pages.');
  if (status === 'xfa') return t('这份 PDF 使用 XFA 表单。', 'This PDF uses an XFA form.');
  if (status === 'too-large') return t('请选择不超过 128 MiB 的 PDF。', 'Use a PDF up to 128 MiB.');
  return t('无法读取这份 PDF 的页面结构。', 'The PDF page structure could not be read.');
}

export function PageReviewSource({ source, loadFile, encrypted, pages, revision, applying, createWorker, retry, close, children }) {
  const { t } = useLanguage();
  const snapshot = useRef({ pages, revision });
  const { scan, original, error } = usePdfCopySource({ source, encrypted, loadFile, createWorker, inspectOnly: true });
  const mismatch = scan?.status === 'ready' && !applying &&
    (scan.rows.length !== pages.length || snapshot.current.revision !== revision);
  if (scan?.status === 'ready' && original && !mismatch) return children({ original, rows: scan.rows, ...snapshot.current });
  return <>
    {error || mismatch ? <p role="alert">{error || t('页面已改动，请重新读取 PDF。', 'The pages have changed. Read the PDF again.')}</p> :
      scan ? <p role="status">{preparationMessage(scan.status, t)}</p> :
        <Loader>{t('正在核对页面和跳转目标…', 'Checking pages and their destinations…')}</Loader>}
    <div className="dialog-actions">
      {(error || mismatch) && <Button onClick={retry}>{t('重新读取', 'Read again')}</Button>}
      <Button onClick={close}>{t('返回页面总览', 'Back to page overview')}</Button>
    </div>
  </>;
}
