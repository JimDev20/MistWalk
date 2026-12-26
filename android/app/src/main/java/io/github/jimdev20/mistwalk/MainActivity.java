package io.github.jimdev20.mistwalk;

import android.app.AlertDialog;
import android.os.Bundle;
import android.webkit.JsPromptResult;
import android.webkit.WebView;
import android.widget.EditText;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebChromeClient;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(WalkTrackerPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        // Capacitor's own text question ignores the suggested answer and opens empty. This one fills it in.
        getBridge().getWebView().setWebChromeClient(new BridgeWebChromeClient(getBridge()) {
            @Override
            public boolean onJsPrompt(WebView view, String url, String message, String suggestion, JsPromptResult result) {
                if (isFinishing()) {
                    result.cancel();
                    return true;
                }
                EditText input = new EditText(MainActivity.this);
                input.setSingleLine(true);
                input.setText(suggestion);
                input.selectAll();
                new AlertDialog.Builder(MainActivity.this)
                    .setMessage(message)
                    .setView(input)
                    .setPositiveButton(android.R.string.ok, (dialog, button) -> result.confirm(input.getText().toString()))
                    .setNegativeButton(android.R.string.cancel, (dialog, button) -> result.cancel())
                    .setOnCancelListener((dialog) -> result.cancel())
                    .show();
                return true;
            }
        });
    }
}
