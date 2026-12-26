package io.github.jimdev20.mistwalk;

import android.graphics.Color;
import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(WalkTrackerPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        // Seen behind the clock and the navigation bar.
        getWindow().getDecorView().setBackgroundColor(Color.rgb(7, 7, 7));
    }
}
