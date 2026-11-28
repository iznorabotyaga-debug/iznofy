package app.iznofy.music;

import android.net.Uri;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebView;

public class IznofyChromeClient extends WebChromeClient {
    private final MainActivity activity;

    public IznofyChromeClient(MainActivity activity) {
        this.activity = activity;
    }

    @Override
    public boolean onShowFileChooser(
            WebView view,
            ValueCallback<Uri[]> filePathCallback,
            FileChooserParams fileChooserParams
    ) {
        return activity.openDeviceAudioPicker(filePathCallback);
    }
}
