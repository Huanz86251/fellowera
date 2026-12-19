import ArchiveConverter from './ArchiveConverter.jsx';
import OfficeConverter from './OfficeConverter.jsx';
import './pdf-converter.css';

export default function PdfConverter({ input }) {
  return input === 'office' ? <OfficeConverter /> : <ArchiveConverter />;
}
