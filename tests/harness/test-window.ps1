# A plain, non-sensitive window used as the window-capture target.
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$form = New-Object System.Windows.Forms.Form
$form.Text = 'BS-WINDOW-TEST'
$form.Size = New-Object System.Drawing.Size(640, 360)
$form.StartPosition = 'Manual'
$form.Location = New-Object System.Drawing.Point(40, 40)
$form.BackColor = [System.Drawing.Color]::FromArgb(0, 120, 80)
$label = New-Object System.Windows.Forms.Label
$label.Text = 'broadcast-studio window capture test'
$label.ForeColor = [System.Drawing.Color]::White
$label.Font = New-Object System.Drawing.Font('Segoe UI', 20)
$label.AutoSize = $true
$label.Location = New-Object System.Drawing.Point(20, 140)
$form.Controls.Add($label)
[void]$form.ShowDialog()
