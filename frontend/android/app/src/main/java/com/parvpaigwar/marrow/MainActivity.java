package com.parvpaigwar.marrow;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;
import com.parvpaigwar.marrow.files.MarrowFilesPlugin;
import com.parvpaigwar.marrow.auth.MarrowGooglePlugin;
import com.parvpaigwar.marrow.icons.MarrowIconPlugin;
import com.parvpaigwar.marrow.localmusic.MarrowLocalMusicPlugin;
import com.parvpaigwar.marrow.media.MarrowMediaPlugin;
import com.parvpaigwar.marrow.updates.MarrowUpdaterPlugin;

public class MainActivity extends BridgeActivity {

    @Override
    public void onCreate(Bundle savedInstanceState) {
        // Local plugins (in this app module, not from npm) must be registered before the bridge starts
        registerPlugin(MarrowMediaPlugin.class);
        registerPlugin(MarrowUpdaterPlugin.class);
        registerPlugin(MarrowGooglePlugin.class);
        registerPlugin(MarrowIconPlugin.class);
        registerPlugin(MarrowLocalMusicPlugin.class);
        registerPlugin(MarrowFilesPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
