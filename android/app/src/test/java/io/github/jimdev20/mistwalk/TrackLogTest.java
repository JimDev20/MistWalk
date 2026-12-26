package io.github.jimdev20.mistwalk;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.io.File;
import java.io.FileWriter;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class TrackLogTest {

    @Rule
    public TemporaryFolder folder = new TemporaryFolder();

    @Test
    public void pointsSurviveARestartUntilTheyAreSaved() throws Exception {
        File file = new File(folder.getRoot(), "points.csv");
        TrackLog log = new TrackLog(file);
        for (int i = 1; i <= 10; i++) assertTrue(log.add("t" + i + ",1,2"));
        log.drop(4);

        TrackLog again = new TrackLog(file);
        assertEquals(6, again.size());
        assertEquals("t5,1,2", again.after(0, 1).get(0).csv);
        assertEquals(2, again.after(8, 300).size());
        assertTrue(again.add("t11,1,2"));
        assertEquals(11, again.after(10, 5).get(0).seq);
        again.clear();
        assertEquals(0, new TrackLog(file).size());
    }

    @Test
    public void aLineCutOffByACrashIsSkipped() throws Exception {
        File file = new File(folder.getRoot(), "points.csv");
        try (FileWriter out = new FileWriter(file)) {
            out.write("1,a,1,2;\n2,b,1");
        }
        TrackLog log = new TrackLog(file);
        assertEquals(1, log.size());
    }

    @Test
    public void aFullListRefusesMore() {
        TrackLog log = new TrackLog(new File(folder.getRoot(), "none/points.csv"));
        for (int i = 0; i < TrackLog.MAX_POINTS; i++) log.add("x");
        assertFalse(log.add("x"));
    }
}
