# The native host calls Java methods by name from JNI, and NativeHost opens its network client by
# reflection, so an app that shrinks its code keeps the host's classes and their members.
-keep class dev.null3d.nativehost.** { *; }
