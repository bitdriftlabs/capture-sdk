# Looked up by name to tell whether this version of Compose says which nodes have a background.
# Matches nothing before Compose 1.10.0, or in an app without Compose.
-keepclasseswithmembers class androidx.compose.ui.semantics.SemanticsProperties {
    *** getShape();
}
