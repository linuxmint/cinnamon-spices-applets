#!/usr/bin/python3
import os,sys,subprocess,threading,gettext,locale
import gi
gi.require_version('Gtk', '3.0')
from gi.repository import Gtk, GLib

home = os.path.expanduser("~")
gettext.install("PDFManager@cinnamon.org", home + "/.local/share/locale")

def all_threads_are_dead(threads):
	for t in threads:
		if t.is_alive():
			return False
	return True
	
def update_progress(bar):
	bar.pulse()
	return GLib.SOURCE_CONTINUE # returns True as long as the timeout should continue to be called
	
def PdfCommand(args, link):
	# args is a list: no shell is involved, so filenames are never interpreted
	result = subprocess.run(args)
	if link != None:
		if result.returncode == 0 and os.path.isfile(link + '_t.pdf'):
			os.replace(link + '_t.pdf', link)
		elif os.path.exists(link + '_t.pdf'):
			os.remove(link + '_t.pdf')

def pdftk_is_installed(first):
	if os.path.isfile('/usr/bin/pdftk'):
		return True
	
	confirm = Gtk.MessageDialog(
					parent=Gtk.Window(),
					message_type=Gtk.MessageType.QUESTION, 
					buttons=Gtk.ButtonsType.YES_NO,
					text=_('Installation of PDF Toolkit necessary'))
	if first:
		confirm.format_secondary_text(_('Do you want to install PDF toolkit? Your operations will be performed after the installation.'))
	else:
		confirm.format_secondary_text(_('Installation failed. Do you want to try again? Your operations will be performed after the installation.'))
	response = confirm.run()
	confirm.destroy()
	
	if response == Gtk.ResponseType.YES:
		os.system('apturl apt://pdftk')
		return pdftk_is_installed(0)
	return False
		
def reduce():
	dialogO = Gtk.FileChooserDialog(title=_("Select your PDF..."),
									action=Gtk.FileChooserAction.OPEN)
	dialogO.add_buttons(Gtk.STOCK_CANCEL, Gtk.ResponseType.CANCEL,
						Gtk.STOCK_OPEN, Gtk.ResponseType.OK)
	dialogO.set_default_response(Gtk.ResponseType.OK)
	dialogO.set_select_multiple(True)

	filter = Gtk.FileFilter()
	filter.set_name(_("PDF Files"))
	filter.add_pattern("*.pdf")
	dialogO.add_filter(filter)
	
	response = dialogO.run()
	files = dialogO.get_filenames()
	dialogO.destroy()

	if response == Gtk.ResponseType.OK:
		win = Gtk.Window()
		bar = Gtk.ProgressBar()
		win.add(bar)
		win.set_title(_('Reducing PDF'))
		win.set_border_width(10)
		bar.set_text(_('Your PDF are reducing... Don\'t manipulate selected files!'))
		bar.set_show_text(True)
		win.show_all()
		
		t_list = []
		for f in files:
			# args= binds f now; the former lambda read f late, so threads could process the wrong file
			t = threading.Thread(target = PdfCommand, args = (['gs', '-dBATCH', '-dNOPAUSE', '-q', '-dPDFSTOPONERROR', '-sDEVICE=pdfwrite', '-sOutputFile=' + f.replace('%', '%%') + '_t.pdf', f], f))
			t.start()
			t_list.append(t)
		
		id_time = GLib.timeout_add(50, update_progress, bar)
		while not all_threads_are_dead(t_list):
			Gtk.main_iteration_do(True) # processes events, so the progress bar is updated
		GLib.source_remove(id_time)
		win.destroy()

def merge():
	if pdftk_is_installed(1):
		dialogO = Gtk.FileChooserDialog(title=_("Select your PDF..."),
										action=Gtk.FileChooserAction.OPEN)
		dialogO.add_buttons(Gtk.STOCK_CANCEL, Gtk.ResponseType.CANCEL,
							Gtk.STOCK_OPEN, Gtk.ResponseType.OK)
		dialogO.set_default_response(Gtk.ResponseType.OK)
		dialogO.set_select_multiple(True)

		filter = Gtk.FileFilter()
		filter.set_name(_("PDF Files"))
		filter.add_pattern("*.pdf")
		dialogO.add_filter(filter)
		
		response = dialogO.run()
		files = dialogO.get_filenames()
		dialogO.destroy()
		
		if response == Gtk.ResponseType.OK:
			
			dialogE = Gtk.FileChooserDialog(title=_("Save as..."),
											action=Gtk.FileChooserAction.SAVE)
			dialogE.add_buttons(Gtk.STOCK_CANCEL, Gtk.ResponseType.CANCEL,
								Gtk.STOCK_SAVE, Gtk.ResponseType.OK)
			dialogE.set_default_response(Gtk.ResponseType.OK)
			dialogE.set_do_overwrite_confirmation(True)
			dialogE.set_current_name("merged.pdf") # former string was "*.pdf" which is not a valid filename
			dialogE.add_filter(filter)
			
			response = dialogE.run()
			f = dialogE.get_filename()
			dialogE.destroy()
			
			if response == Gtk.ResponseType.OK:
			
				t = threading.Thread(target = PdfCommand, args = (['pdftk'] + files + ['cat', 'output', f], None))
				t.start()
				
				win = Gtk.Dialog(title=_('Merging PDF')) # former Gtk.Window() was not modal, so the user could manipulate files while merging
				bar = Gtk.ProgressBar()
				win.get_content_area().pack_start(bar, True, True, 0)
				bar.set_text(_('Your PDF are being merged... Don\'t manipulate selected files!')) # previous text was inconsistent and prevented translation
				bar.set_show_text(True)
				win.show_all()
				
				id_time = GLib.timeout_add(50, update_progress, bar)
				while not all_threads_are_dead([t]):
					Gtk.main_iteration_do(True) # processes events, so the progress bar is updated
				GLib.source_remove(id_time)
				win.destroy()

def extract():
	if pdftk_is_installed(1):
		dialogO = Gtk.FileChooserDialog(title=_("Select your PDF..."),
										action=Gtk.FileChooserAction.OPEN)
		dialogO.add_buttons(Gtk.STOCK_CANCEL, Gtk.ResponseType.CANCEL,
							Gtk.STOCK_OPEN, Gtk.ResponseType.OK)
		dialogO.set_default_response(Gtk.ResponseType.OK)

		filter = Gtk.FileFilter()
		filter.set_name(_("PDF Files"))
		filter.add_pattern("*.pdf")
		dialogO.add_filter(filter)
	
		response = dialogO.run()
		f = dialogO.get_filename()
		dialogO.destroy()
		
		if response == Gtk.ResponseType.OK:
	
			win = Gtk.Dialog(title=_('Extract PDF')) 
			win.add_buttons(Gtk.STOCK_CANCEL, Gtk.ResponseType.CANCEL,
							Gtk.STOCK_OK, Gtk.ResponseType.OK)
			
			e = Gtk.Entry()
			b1 = Gtk.RadioButton(label=_('Extract following pages (example: 1-10 15-17):'))
			b2 = Gtk.RadioButton.new_from_widget(b1)
			b2.set_label(_('Extract even pages'))
			b3 = Gtk.RadioButton.new_from_widget(b1)
			b3.set_label(_('Extract odd pages'))
		
			b1.connect('toggled', lambda x, y: e.set_editable(True), None)
			b2.connect('toggled', lambda x, y: e.set_editable(False), None)
			b3.connect('toggled', lambda x, y: e.set_editable(False), None)
		
			vbox = win.get_content_area()
			vbox.pack_start(b1, True, True, 0)
			vbox.pack_start(e, True, True, 0)
			vbox.pack_start(b2, True, True, 0)
			vbox.pack_start(b3, True, True, 0)
		
			win.show_all()
			response = win.run()
			t = e.get_text()
			win.destroy()
		
			if response == Gtk.ResponseType.OK:
				dialogE = Gtk.FileChooserDialog(title=_('Save as...'),
												action=Gtk.FileChooserAction.SAVE)
				dialogE.add_buttons(Gtk.STOCK_CANCEL, Gtk.ResponseType.CANCEL,
									Gtk.STOCK_SAVE, Gtk.ResponseType.OK)
				dialogE.set_default_response(Gtk.ResponseType.OK)
				dialogE.set_do_overwrite_confirmation(True)
				dialogE.set_current_name("extract.pdf")
				dialogE.add_filter(filter)
				response = dialogE.run()
		
				if response == Gtk.ResponseType.OK:
					# arguments are passed as a list, so no shell is involved and filenames are never interpreted
					if b1.get_active():
						PdfCommand(['pdftk', f, 'cat'] + t.split() + ['output', dialogE.get_filename()], None)
					elif b2.get_active():
						PdfCommand(['pdftk', f, 'cat', 'even', 'output', dialogE.get_filename()], None)
					else:
						PdfCommand(['pdftk', f, 'cat', 'odd', 'output', dialogE.get_filename()], None)
				dialogE.destroy()

def flip():
	if pdftk_is_installed(1):
		dialogO = Gtk.FileChooserDialog(title=_("Select your PDF..."),
										action=Gtk.FileChooserAction.OPEN)
		dialogO.add_buttons(Gtk.STOCK_CANCEL, Gtk.ResponseType.CANCEL,
							Gtk.STOCK_OPEN, Gtk.ResponseType.OK)
		dialogO.set_default_response(Gtk.ResponseType.OK)
		dialogO.set_select_multiple(True)

		filter = Gtk.FileFilter()
		filter.set_name(_("PDF Files"))
		filter.add_pattern("*.pdf")
		dialogO.add_filter(filter)

		if dialogO.run() == Gtk.ResponseType.OK:
			for f in dialogO.get_filenames():
				PdfCommand(['pdftk', f, 'cat', '1-enddown', 'output', f + '_t.pdf'], f)
		dialogO.destroy()

def rotate_left():
	if pdftk_is_installed(1):
		dialogO = Gtk.FileChooserDialog(title=_("Select your PDF..."),
										action=Gtk.FileChooserAction.OPEN)
		dialogO.add_buttons(Gtk.STOCK_CANCEL, Gtk.ResponseType.CANCEL,
							Gtk.STOCK_OPEN, Gtk.ResponseType.OK)
		dialogO.set_default_response(Gtk.ResponseType.OK)
		dialogO.set_select_multiple(True)

		filter = Gtk.FileFilter()
		filter.set_name(_("PDF Files"))
		filter.add_pattern("*.pdf")
		dialogO.add_filter(filter)

		if dialogO.run() == Gtk.ResponseType.OK:
			for f in dialogO.get_filenames():
				PdfCommand(['pdftk', f, 'cat', '1-endleft', 'output', f + '_t.pdf'], f)
		dialogO.destroy()


def rotate_right():
	if pdftk_is_installed(1):
		dialogO = Gtk.FileChooserDialog(title=_("Select your PDF..."),
										action=Gtk.FileChooserAction.OPEN)
		dialogO.add_buttons(Gtk.STOCK_CANCEL, Gtk.ResponseType.CANCEL,
							Gtk.STOCK_OPEN, Gtk.ResponseType.OK)
		dialogO.set_default_response(Gtk.ResponseType.OK)
		dialogO.set_select_multiple(True)

		filter = Gtk.FileFilter()
		filter.set_name(_("PDF Files"))
		filter.add_pattern("*.pdf")
		dialogO.add_filter(filter)

		if dialogO.run() == Gtk.ResponseType.OK:
			for f in dialogO.get_filenames():
				PdfCommand(['pdftk', f, 'cat', '1-endright', 'output', f + '_t.pdf'], f)
		dialogO.destroy()


if sys.argv[1] == "-r":
	reduce()
elif sys.argv[1] == "-m":
	merge()
elif sys.argv[1] == "-e":
	extract()
elif sys.argv[1] == "-f":
	flip()
elif sys.argv[1] == "-rl":
	rotate_left()
elif sys.argv[1] == "-rr":
	rotate_right()
