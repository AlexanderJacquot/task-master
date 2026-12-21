# R8 rules for the release build (ADR 053).

# JNA loads libtaskmaster_mobile.so and binds it by reflection: its own classes, and every
# Structure, Callback and Library subclass with its fields and methods, must keep their names.
-dontwarn java.awt.**
-keep class com.sun.jna.** { *; }
-keepclassmembers class * extends com.sun.jna.** { *; }
-keep class * implements com.sun.jna.Callback { *; }
-keep class * implements com.sun.jna.Library { *; }

# The UniFFI bindings (generated into uniffi/): the Rust side calls back into them through
# JNA (listeners, foreign futures), and RustBuffer is a JNA Structure read by field name.
-keep class uniffi.** { *; }
