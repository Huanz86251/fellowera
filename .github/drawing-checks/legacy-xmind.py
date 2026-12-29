"""Create and independently reopen synthetic legacy XMind XML workbooks."""
from pathlib import Path
import subprocess
import tempfile
from zipfile import ZipFile

import xmind
from xmind.core.const import TOPIC_DETACHED


def check_source(path, reviewed):
    with ZipFile(path) as archive:
        assert "content.xml" in archive.namelist() and "content.json" not in archive.namelist()
        assert ("comments.xml" in archive.namelist()) == (path.stem != "absent")
    first, second = xmind.load(str(path)).getSheets()
    draft, jump = first.getRootTopic().getSubTopics()
    [side] = first.getRootTopic().getSubTopics(TOPIC_DETACHED)
    [target] = second.getRootTopic().getSubTopics()
    assert draft.getNotes() == "p < 0.05 & n > 30" and draft.getLabels() == "Prévu"
    assert draft.getComments() == ("Hold release\nRevise budget" if reviewed else None)
    assert jump.getHyperlink() == "xmind:#" + target.getID()
    [link] = first.getRelationships()
    assert (link.getEnd1ID(), link.getEnd2ID(), link.getTitle()) == (draft.getID(), side.getID(), "Compare")


with tempfile.TemporaryDirectory() as folder:
    # This writer creates temporary XML parts using tempfile.mkdtemp.
    tempfile.tempdir = folder
    book = xmind.load(str(Path(folder) / "study.xmind"))
    first, second = book.getPrimarySheet(), book.createSheet()
    first.setTitle("Field study")
    second.setTitle("Results")
    first.getRootTopic().setTitle("Survey")
    second.getRootTopic().setTitle("Report")
    draft = first.getRootTopic().addSubTopic()
    draft.setTitle("Sample")
    draft.setPlainNotes("p < 0.05 & n > 30")
    draft.addLabel("Prévu")
    side = first.getRootTopic().addSubTopic(topics_type=TOPIC_DETACHED)
    side.setTitle("Baseline")
    first.createRelationship(draft, side, title="Compare")
    target = second.getRootTopic().addSubTopic()
    target.setTitle("Sample")
    jump = first.getRootTopic().addSubTopic()
    jump.setTitle("Read results")
    jump.setTopicHyperlink(target.getID())
    for kind in ("absent", "empty", "reviewed"):
        path = Path(folder) / (kind + ".xmind")
        if kind == "reviewed":
            draft.addComment("Hold release", author="ReviewerA")
            draft.addComment("Revise budget", author="ReviewerB")
        xmind.save(book, path=str(path), only_content=kind == "absent")
        check_source(path, kind == "reviewed")
    subprocess.run(["node", Path(__file__).with_suffix(".mjs"), folder], check=True, timeout=30)
