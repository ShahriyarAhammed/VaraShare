package com.varashare.app;

import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.graphics.Color;

import com.getcapacitor.BridgeActivity;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsControllerCompat;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        // Keep web content below the system status bar (no overlap/cutoff).
        WindowCompat.setDecorFitsSystemWindows(getWindow(), true);

        // Light status bar background with dark icons/text for visibility (time, icons, battery).
        getWindow().setStatusBarColor(Color.parseColor("#F7F8FC"));
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            getWindow().setNavigationBarColor(Color.WHITE);
        }

        View decorView = getWindow().getDecorView();
        WindowInsetsControllerCompat insetsController =
                WindowCompat.getInsetsController(getWindow(), decorView);
        if (insetsController != null) {
            insetsController.setAppearanceLightStatusBars(true);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                insetsController.setAppearanceLightNavigationBars(true);
            }
        }
    }
}
