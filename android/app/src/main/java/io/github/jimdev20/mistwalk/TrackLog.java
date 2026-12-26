package io.github.jimdev20.mistwalk;

import android.content.Context;
import android.util.Log;
import java.io.BufferedReader;
import java.io.File;
import java.io.FileReader;
import java.io.FileWriter;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;

/**
 * GPS points waiting for the map. Every point is written to a file at once, so a walk survives when Android
 * freezes or closes the app. Points leave the file only after the map says it has saved them.
 */
final class TrackLog {

    static final int MAX_POINTS = 40_000;
    private static TrackLog instance;

    static synchronized TrackLog get(Context context) {
        if (instance == null) instance = new TrackLog(new File(context.getApplicationContext().getFilesDir(), "walk-points.csv"));
        return instance;
    }

    static final class Point {
        final long seq;
        final String csv;

        Point(long seq, String csv) {
            this.seq = seq;
            this.csv = csv;
        }
    }

    private final File file;
    private final ArrayList<Point> points = new ArrayList<>();
    private long lastSeq = 0;

    TrackLog(File file) {
        this.file = file;
        if (!file.exists()) return;
        try (BufferedReader in = new BufferedReader(new FileReader(file))) {
            String line;
            while ((line = in.readLine()) != null) {
                // Every full line ends with ";". A line cut off by a crash is skipped.
                int comma = line.indexOf(',');
                if (comma < 1 || !line.endsWith(";")) continue;
                try {
                    long seq = Long.parseLong(line.substring(0, comma));
                    points.add(new Point(seq, line.substring(comma + 1, line.length() - 1)));
                    lastSeq = Math.max(lastSeq, seq);
                } catch (NumberFormatException ignored) {
                    // Skip a damaged line.
                }
            }
        } catch (IOException e) {
            Log.w("MistWalk", "Could not read waiting points", e);
        }
    }

    /** Returns false when the list is full and the point was not kept. */
    synchronized boolean add(String csv) {
        if (points.size() >= MAX_POINTS) return false;
        Point point = new Point(++lastSeq, csv);
        points.add(point);
        try (FileWriter out = new FileWriter(file, true)) {
            out.write(point.seq + "," + csv + ";\n");
        } catch (IOException e) {
            Log.w("MistWalk", "Could not store a point", e);
        }
        return true;
    }

    synchronized List<Point> after(long seq, int limit) {
        ArrayList<Point> out = new ArrayList<>();
        for (Point point : points) {
            if (point.seq <= seq) continue;
            out.add(point);
            if (out.size() >= limit) break;
        }
        return out;
    }

    synchronized int size() {
        return points.size();
    }

    /** Forget the points up to and including this one. */
    synchronized void drop(long seq) {
        if (!points.removeIf(point -> point.seq <= seq)) return;
        File next = new File(file.getPath() + ".new");
        try (FileWriter out = new FileWriter(next, false)) {
            for (Point point : points) out.write(point.seq + "," + point.csv + ";\n");
        } catch (IOException e) {
            Log.w("MistWalk", "Could not tidy the waiting points", e);
            return;
        }
        if (!next.renameTo(file)) Log.w("MistWalk", "Could not replace the waiting points");
    }

    synchronized void clear() {
        drop(Long.MAX_VALUE);
    }
}
