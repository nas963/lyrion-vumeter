package Plugins::VUMeter::MaterialBridge;

# Block that Material's custom.js uses to load our script (VU meter on the Now Playing page).
# Pure Perl, no Lyrion. Blocks of other plugins (AudioCD, Unified Music...) and any other code in
# custom.js are never touched: only the text between our markers changes. (Same as in the AudioCD plugin.)

use strict;
use warnings;
use utf8;

my $START = '// VUMeter start';
my $END   = '// VUMeter end';

# ?v= is the plugin version (after an update the browser does not take the old script from its cache) and the hour (dev copy)
sub block {
	my ($version) = @_;
	$version = '' unless defined $version && $version =~ /\A[0-9A-Za-z._-]+\z/;
	return <<"END_BLOCK";
$START
(function () {
    var script = document.createElement("script");
    script.src = "/plugins/VUMeter/material/vumeter-material.js?v=$version-" + Math.floor(Date.now() / 3600000);
    document.body.appendChild(script);
})();
$END
END_BLOCK
}

# Removes only our block (with its trailing newline); without the block the text stays the same.
# Tolerates \r\n. Leftover (start without end): the marker is removed and, if our function stands right
# after it, that function up to the first "})();"; code after it is not touched (nor blocks of other plugins).
sub remove_custom_js {
	my ($text) = @_;

	$text //= '';
	$text =~ s/^\Q$START\E[ \t]*\r?\n.*?^\Q$END\E[ \t]*(?:\r?\n|\z)//ms;
	$text =~ s/^\Q$START\E[ \t]*(?:\r?\n|\z)(?:\(function \(\) \{[^\n]*\n.*?^\}\)\(\);[ \t]*(?:\r?\n|\z))?//ms;
	$text =~ s/^\Q$END\E[ \t]*(?:\r?\n|\z)//m;
	return $text;
}

# Our block is at the end of the text, exactly once (a repeated call does not change the result).
sub merge_custom_js {
	my ($text, $version) = @_;

	$text = remove_custom_js($text);
	$text .= "\n" if length $text && $text !~ /\n\z/;
	return $text . block($version);
}

# Writes our block into <prefs>/material-skin/custom.js (creates the folder if needed); does not touch the rest of the file.
# The file is not written if the text does not change. Throws an exception on an I/O error.
sub install {
	my ($dir, $version) = @_;

	return _rewrite("$dir/custom.js", sub { merge_custom_js($_[0], $version) }, 1);
}

# Removes our block from custom.js (a file that does not exist is not created).
sub uninstall {
	my ($dir) = @_;

	return _rewrite("$dir/custom.js", \&remove_custom_js, 0);
}

# load($dir, $version) - has Material Skin load our script; for postinitPlugin, when Material is loaded too.
# Material 6.5.1 and newer: registerPluginJS, and our block from an older version is removed from custom.js.
# An older Material: the block in custom.js. No Material: nothing.
# ?v= is the time of the script file: browsers keep the script for 7 days, so an update needs a new address.
sub load {
	my ($dir, $version) = @_;

	my $material = 'Plugins::MaterialSkin::Plugin';
	return 0 unless $material->can('initPlugin');
	my $register = $material->can('registerPluginJS') or return install($dir, $version);
	(my $file = __FILE__) =~ s{[^/\\]*\z}{HTML/EN/plugins/VUMeter/material/vumeter-material.js};
	$register->('plugins/VUMeter/material/vumeter-material.js?v=' . ((stat $file)[9] // 0));
	return uninstall($dir);
}

# Only ENOENT means "no file"; any other read error throws an exception (an existing file is never
# overwritten if it was not read). The write is atomic: a temp file in the same folder, then rename;
# on error the temp file is deleted, the original stays.
sub _rewrite {
	my ($file, $fn, $create) = @_;

	my $current = '';
	my $mode;
	if (open my $in, '<:raw', $file) {
		local $/;
		$current = <$in>;
		defined $current or die "$file: $!";
		close $in or die "$file: $!";
		$mode = (stat $file)[2];
		$mode = $mode & 07777 if defined $mode;
	}
	elsif ($!{ENOENT}) {
		return 0 unless $create;
	}
	else {
		die "$file: $!";
	}
	my $new = $fn->($current);
	return 0 if $new eq $current;

	(my $parent = $file) =~ s{/[^/]*\z}{};
	require File::Path;
	File::Path::make_path($parent) unless -d $parent;

	my $tmp = "$file.vumeter.$$";
	my $ok = eval {
		open my $out, '>:raw', $tmp or die "$tmp: $!\n";
		print {$out} $new or die "$tmp: $!\n";
		close $out or die "$tmp: $!\n";
		chmod $mode, $tmp if defined $mode;
		rename $tmp, $file or die "$file: $!\n";
		1;
	};
	unless ($ok) {
		my $err = $@;
		unlink $tmp;
		die $err;
	}
	return 1;
}

1;
