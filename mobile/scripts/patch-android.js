// Run after `cap add android`: adds permissions, the native video plugin (Media3 Transformer) and its dependency.
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..', 'android', 'app');
const man = path.join(root, 'src', 'main', 'AndroidManifest.xml');
let x = fs.readFileSync(man, 'utf8');
const add = [
  '<uses-permission android:name="android.permission.CAMERA" />',
  '<uses-permission android:name="android.permission.READ_MEDIA_IMAGES" />',
  '<uses-permission android:name="android.permission.READ_MEDIA_VIDEO" />',
  '<uses-permission android:name="android.permission.READ_MEDIA_AUDIO" />',
  '<uses-permission android:name="android.permission.READ_EXTERNAL_STORAGE" android:maxSdkVersion="32" />',
  '<uses-permission android:name="android.permission.FOREGROUND_SERVICE" />',
  '<uses-permission android:name="android.permission.FOREGROUND_SERVICE_DATA_SYNC" />',
  '<uses-permission android:name="android.permission.WAKE_LOCK" />',
  '<uses-permission android:name="android.permission.POST_NOTIFICATIONS" />',
  '<uses-feature android:name="android.hardware.camera" android:required="false" />',
].filter(l => !x.includes(l.match(/android:name="([^"]+)"/)[1]));
if (add.length) x = x.replace('<application', add.join('\n    ') + '\n    <application');
if (!x.includes('largeHeap')) x = x.replace('<application', '<application android:largeHeap="true"');
if (!x.includes('DocForgeService')) x = x.replace('</application>', '    <service android:name=".DocForgeService" android:exported="false" android:foregroundServiceType="dataSync" />\n    </application>');
fs.writeFileSync(man, x);
console.log('Patched manifest (+' + add.length + ' permissions)');

// native plugin
const appId = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'capacitor.config.json'), 'utf8')).appId;
const pkgDir = path.join(root, 'src', 'main', 'java', ...appId.split('.'));
if (!fs.existsSync(path.join(pkgDir, 'MainActivity.java'))) throw new Error('MainActivity.java not found in ' + pkgDir);
fs.writeFileSync(path.join(pkgDir, 'NativeVideoPlugin.java'), fs.readFileSync(path.join(__dirname, '..', 'native', 'NativeVideoPlugin.java'), 'utf8').replace('__PACKAGE__', appId));
fs.writeFileSync(path.join(pkgDir, 'DocForgeService.java'), fs.readFileSync(path.join(__dirname, '..', 'native', 'DocForgeService.java'), 'utf8').replace('__PACKAGE__', appId));
fs.writeFileSync(path.join(pkgDir, 'MainActivity.java'),
`package ${appId};

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(NativeVideoPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
`);
// dependency
for (const g of ['build.gradle', 'build.gradle.kts']) {
  const f = path.join(root, g); if (!fs.existsSync(f)) continue;
  let s = fs.readFileSync(f, 'utf8');
  if (!s.includes('media3-transformer')) {
    const V = '1.8.0', q = g.endsWith('kts') ? '"' : "'";
    const deps = ['transformer', 'effect', 'common'].map(m => `    implementation ${g.endsWith('kts') ? '(' : ''}${q}androidx.media3:media3-${m}:${V}${q}${g.endsWith('kts') ? ')' : ''}`).join('\n');
    s = s.replace(/dependencies\s*\{/, m => m + '\n' + deps);
    fs.writeFileSync(f, s);
  }
  console.log('Patched', g);
}
