package app.iznofy.music;

import org.json.JSONObject;
import java.util.concurrent.CountDownLatch;

public class ResolveWorkerTask implements Runnable {
    private final IznofyServer server;
    private final int mode;
    private final String artist;
    private final String title;
    private final String sourceTag;
    private final int expectedDur;
    private final JSONObject[] results;
    private final CountDownLatch strictLatch;
    private final CountDownLatch allLatch;

    public ResolveWorkerTask(
            IznofyServer server,
            int mode,
            String artist,
            String title,
            String sourceTag,
            int expectedDur,
            JSONObject[] results,
            CountDownLatch strictLatch,
            CountDownLatch allLatch
    ) {
        this.server = server;
        this.mode = mode;
        this.artist = artist;
        this.title = title;
        this.sourceTag = sourceTag;
        this.expectedDur = expectedDur;
        this.results = results;
        this.strictLatch = strictLatch;
        this.allLatch = allLatch;
    }

    @Override
    public void run() {
        try {
            JSONObject res = server.runResolveWorker(mode, artist, title, sourceTag, expectedDur);
            results[mode] = res;
            if (res != null && res.optBoolean("strict", false)) {
                strictLatch.countDown();
            }
        } catch (Exception ignored) {
        } finally {
            allLatch.countDown();
            if (allLatch.getCount() == 0) {
                strictLatch.countDown();
            }
        }
    }
}
