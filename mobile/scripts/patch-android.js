// Adds the permissions DocForge needs to the generated Android manifest (run after `cap add android`).
const fs = require('fs'), path = require('path');
const f = path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
let x = fs.readFileSync(f, 'utf8');
const add = [
  '<uses-permission android:name="android.permission.CAMERA" />',
  '<uses-permission android:name="android.permission.READ_MEDIA_IMAGES" />',
  '<uses-permission android:name="android.permission.READ_MEDIA_VIDEO" />',
  '<uses-permission android:name="android.permission.READ_MEDIA_AUDIO" />',
  '<uses-permission android:name="android.permission.READ_EXTERNAL_STORAGE" android:maxSdkVersion="32" />',
  '<uses-feature android:name="android.hardware.camera" android:required="false" />',
].filter(l => !x.includes(l.match(/android:name="([^"]+)"/)[1]));
if (add.length) x = x.replace('<application', add.join('\n    ') + '\n    <application');
// big videos need a big WebView heap
if (!x.includes('largeHeap')) x = x.replace('<application', '<application android:largeHeap="true"');
fs.writeFileSync(f, x);
console.log('Patched', f, '(+' + add.length + ' permissions)');
