# Keep Tauri plugins, JNI bridges, Google ML Kit Barcode Scanner, CameraX, and Thermal Printer intact
-keepattributes Signature,InnerClasses,EnclosingMethod,SourceFile,LineNumberTable,*Annotation*

# Tauri Android Core & Plugins
-keep class app.tauri.** { *; }
-keep interface app.tauri.** { *; }
-keep class com.ariscaplastik.kasmini.pos.** { *; }
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
-keep class com.luis3132.thermal_printer.** { *; }

# Google ML Kit & Play Services Vision (prevents NullPointerException on InputImage / BarcodeScanner)
-keep class com.google.mlkit.** { *; }
-keep class com.google.android.gms.** { *; }
-keep class com.google.android.datatransport.** { *; }
-keep class com.google.firebase.** { *; }

# AndroidX CameraX
-keep class androidx.camera.** { *; }
-keep interface androidx.camera.** { *; }

# Jackson (used by Tauri Android plugin arg deserialization)
-keep class com.fasterxml.jackson.** { *; }
