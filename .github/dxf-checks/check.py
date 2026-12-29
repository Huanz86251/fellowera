"""Edit a grouped label in an independent CAD library without repairing the drawing."""

from pathlib import Path
import sys
from tempfile import TemporaryDirectory

import ezdxf
from ezdxf.audit import AuditError
from ezdxf.tools.text import plain_mtext


def verify(doc, version, label):
    audit = doc.audit()
    if audit.errors or audit.fixes:
        raise ValueError([issue.message for issue in audit.errors + audit.fixes][:5])
    assert doc.dxfversion == version and doc.units == 4
    assert doc.layers.get("Construction").is_off()
    assert doc.layers.get("Centre").is_locked()
    dimension, custom = doc.modelspace().query("DIMENSION")
    assert dimension.get_measurement() == 80 and dimension.dxf.text == "<>"
    assert plain_mtext(custom.dxf.text) == "D^2 %%p"
    assert [part.plain_text(fast=False) for part in custom.virtual_entities() if part.dxftype() == "MTEXT"] == ["D^2 %%p"]
    (_, group), = doc.groups
    assert sorted(item.dxftype() for item in group) == ["HATCH", "LWPOLYLINE", "MTEXT"]
    text, = (item for item in group if item.dxftype() == "MTEXT")
    assert text.plain_text(fast=False) == label
    return text


def main():
    with TemporaryDirectory() as temp:
        for version, code in (("r2000", "AC1015"), ("r2010", "AC1024")):
            doc = ezdxf.readfile(Path(sys.argv[1]) / f"fellow-{version}.dxf")
            text = verify(doc, code, "A^2 %%d %%p %%c")
            text.text += " revised"
            edited = Path(temp) / "revised.dxf"
            doc.saveas(edited)
            verify(ezdxf.readfile(edited), code, "A^2 %%d %%p %%c revised")
            # A missing member backlink must trigger a repair even when the file opens.
            (_, group), = doc.groups
            text.discard_reactor_handle(group.dxf.handle)
            assert [issue.code for issue in doc.audit().fixes] == [AuditError.MISSING_PERSISTENT_REACTOR]
            print(f"ezdxf verified {version} groups, labels, layers and dimensions before and after editing.")


if __name__ == "__main__":
    main()
